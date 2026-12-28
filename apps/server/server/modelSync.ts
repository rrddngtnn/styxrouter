// Mounted behind requireAuth. Catalog membership is account-specific, not a static registry override.
import { Hono } from "hono";
import { isCodexDiscoveryModelExcluded } from "../src/shared/services/codexDiscoveryPolicy.ts";
import { getProviderConnectionById, getProviderNodeById } from "../src/lib/db/providers.ts";
import { discoverCustomNodeModels } from "./customNodeModelDiscovery.ts";
import { builtinChatCatalog, isKnownBuiltinProviderId } from "./modelDiscoveryCapability.ts";
import { invalidateDbCache } from "../src/lib/db/readCache.ts";
import { getDbInstance } from "../src/lib/db/core.ts";
import { normalizeSyncedAvailableModels } from "../src/lib/db/models/synced.ts";
import { finishSyncedAvailableModelsWrite } from "../src/lib/db/models/syncedAvailableModelPersistence.ts";
import { isKnownCodexCatalog, reconcileCodexContextWindowsInTransaction } from "../src/lib/contextWindowResolver.ts";
import { randomUUID } from "node:crypto";
import { isConnectionUnavailableToAuxiliaryActivity } from "../src/lib/exclusiveLeaseIsolation.ts";
import { getCodexBackendIdentityHeaders, getCodexClientVersion } from "../open-sse/config/codexClient.ts";
import { getAccessToken } from "../open-sse/services/tokenRefresh.ts";
import { splitClaudeEffortSuffix } from "../open-sse/config/providerModels.ts";
import { updateProviderCredentials } from "../src/sse/services/tokenRefresh.ts";

// Shared by every mounted API instance in this process. A durable fencing token
// additionally prevents an older request in another process from publishing.
const inFlight = new Set<string>();

function markCatalogSynced(db: ReturnType<typeof getDbInstance>, id: string) {
  db.prepare("UPDATE provider_connections SET provider_specific_data = json_set(CASE WHEN json_valid(provider_specific_data) AND json_type(provider_specific_data) = 'object' THEN provider_specific_data ELSE '{}' END, '$.modelCatalogSyncedAt', ?) WHERE id = ?").run(new Date().toISOString(), id);
}

export function createModelSyncApi(deps: { fetch?: typeof fetch } = {}) {
  const api = new Hono();
  api.post("/providers/:id/sync-models", async (c) => {
    const id = c.req.param("id");
    if (inFlight.has(id)) return c.json({ error: "Connection is busy" }, 409);
    inFlight.add(id);
    let fence: string | undefined;
    try {
      const db = getDbInstance();
      fence = randomUUID();
      db.prepare("INSERT OR REPLACE INTO key_value (namespace, key, value) VALUES ('codexSyncFence', ?, ?)").run(id, fence);
      if (await isConnectionUnavailableToAuxiliaryActivity(id)) {
        return c.json({ error: "Connection is busy" }, 409);
      }
      const conn = await getProviderConnectionById(id) as any;
      if (!conn) return c.json({ error: "Connection not found" }, 404);
      if(conn.provider === 'augment-api') {
        if(conn.isActive === false)return c.json({error:'Connection is inactive'},409);
        const {discoverAugment}=await import('../open-sse/services/augmentApi.ts');
        const models=await discoverAugment(conn.providerSpecificData?.apiUrl,conn.apiKey);
        if(!models.length)return c.json({error:'Upstream model catalog has no usable models'},502);
        let published=false;
        db.immediate(()=>{
          const current=db.prepare("SELECT value FROM key_value WHERE namespace = 'codexSyncFence' AND key = ?").get(id) as {value:string}|undefined;
          const active=db.prepare("SELECT is_active,provider_specific_data FROM provider_connections WHERE id = ? AND provider = 'augment-api'").get(id) as {is_active:number;provider_specific_data:string}|undefined;
          if(current?.value!==fence||active?.is_active!==1)return;
          const metadata=JSON.parse(active.provider_specific_data) as {apiUrl?:string};
          if(metadata.apiUrl!==conn.providerSpecificData?.apiUrl)return;
          db.prepare("INSERT OR REPLACE INTO key_value(namespace,key,value) VALUES ('syncedAvailableModels',?,?)").run(`augment-api:${id}`,JSON.stringify(normalizeSyncedAvailableModels(models.map(m=>({...m,supportsTools:true,supportsThinking:true,supportsVision:false})),conn.provider)));
          markCatalogSynced(db, id);
          published=true;
        });
        if(!published)return c.json({error:'Synchronization superseded or inactive'},409);
        finishSyncedAvailableModelsWrite();invalidateDbCache('connections');return c.json({success:true,syncedModels:models.length});
      }
      if (["opencode", "opencode-zen"].includes(conn.provider)) {
        if (conn.isActive === false) return c.json({ error: "Connection is inactive" }, 409);
        if (!conn.apiKey) return c.json({ error: "Connection requires authentication" }, 409);
        // Only PAYG's documented catalog is known. Never invent a Go catalog or
        // publish PAYG membership as subscription entitlement.
        const custom = conn.providerSpecificData?.modelsUrl;
        const customBase = conn.providerSpecificData?.baseUrl;
        if (customBase && !custom) return c.json({ error: "Custom gateway requires an explicit modelsUrl" }, 422);
        const url = custom || "https://opencode.ai/inference/v1/models";
        const { parseAndValidatePublicUrl, parseAndValidateNonMetadataUrl } = await import("../src/shared/network/outboundUrlGuard.ts");
        const { getProviderValidationGuard } = await import("../src/shared/network/outboundUrlGuardPolicy.ts");
        if (getProviderValidationGuard() === "public-only") parseAndValidatePublicUrl(url);
        else parseAndValidateNonMetadataUrl(url);
        const response = await (deps.fetch ?? globalThis.fetch)(url, {
          headers: { Authorization: `Bearer ${conn.apiKey}`, Accept: "application/json", "User-Agent": "StyxRouter/1.0" },
          redirect: "error", signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) return c.json({ error: "Upstream model catalog request failed", upstreamStatus: response.status }, 502);
        const payload = await response.json() as any;
        if (!Array.isArray(payload?.data) || !payload.data.length || payload.data.some((m: any) => typeof m?.id !== "string" || !m.id.trim())) {
          return c.json({ error: "Upstream model catalog is empty or malformed" }, 502);
        }
        const models = normalizeSyncedAvailableModels(payload.data.map((m: any) => ({ id: m.id, name: typeof m.name === "string" ? m.name : m.id })), conn.provider);
        let published = false;
        db.immediate(() => {
          const current = db.prepare("SELECT value FROM key_value WHERE namespace = 'codexSyncFence' AND key = ?").get(id) as any;
          const active = db.prepare("SELECT is_active FROM provider_connections WHERE id = ? AND provider = ?").get(id, conn.provider) as any;
          if (current?.value !== fence || active?.is_active !== 1) return;
          db.prepare("INSERT OR REPLACE INTO key_value(namespace,key,value) VALUES ('syncedAvailableModels',?,?)").run(`${conn.provider}:${id}`, JSON.stringify(models));
          markCatalogSynced(db, id);
          published = true;
        });
        if (!published) return c.json({ error: "Synchronization superseded or inactive" }, 409);
        finishSyncedAvailableModelsWrite();
        invalidateDbCache("connections");
        return c.json({ success: true, syncedModels: models.length });
      }
      const builtin = builtinChatCatalog(conn.provider);
      if (builtin || !isKnownBuiltinProviderId(conn.provider)) {
        if (builtin && conn.authType !== "apikey" && conn.authType !== "api_key") {
          return c.json({ error: "Connection requires API key authentication" }, 409);
        }
        const node = builtin ?? (await getProviderNodeById(conn.provider)) as Record<string, unknown> | null;
        if (!node) return c.json({ error: "Model sync is not supported for this provider" }, 422);
        const discovered = await discoverCustomNodeModels(node, conn, {
          fetch: deps.fetch,
          signal: c.req.raw.signal,
          chatOnly: Boolean(builtin),
        });
        if (discovered.ok === false) return c.json(discovered.error.body, discovered.error.http);
        if (await isConnectionUnavailableToAuxiliaryActivity(id)) {
          return c.json({ error: "Connection is busy" }, 409);
        }
        let published = false;
        const expectedBaseUrl = typeof node.baseUrl === "string" ? node.baseUrl : null;
        const expectedModelsPath = typeof node.modelsPath === "string" ? node.modelsPath : null;
        db.immediate(() => {
          const current = db.prepare("SELECT value FROM key_value WHERE namespace = 'codexSyncFence' AND key = ?").get(id) as { value: string } | undefined;
          const active = db.prepare("SELECT is_active FROM provider_connections WHERE id = ? AND provider = ?").get(id, conn.provider) as { is_active: number } | undefined;
          const occupied = db.prepare("SELECT 1 FROM exclusive_connection_leases WHERE connection_id = ? AND state = 'ACTIVE' AND expires_at > ?").get(id, new Date().toISOString());
          if (occupied || current?.value !== fence || active?.is_active !== 1) return;
          if (!builtin) {
            const liveNode = db.prepare("SELECT base_url, models_path FROM provider_nodes WHERE id = ?").get(conn.provider) as { base_url: string | null; models_path: string | null } | undefined;
            if (!liveNode || (liveNode.base_url ?? null) !== expectedBaseUrl || (liveNode.models_path ?? null) !== expectedModelsPath) return;
          }
          db.prepare("INSERT OR REPLACE INTO key_value(namespace,key,value) VALUES ('syncedAvailableModels',?,?)").run(`${conn.provider}:${id}`, JSON.stringify(discovered.models));
          markCatalogSynced(db, id);
          published = true;
        });
        if (!published) return c.json({ error: "Synchronization superseded or inactive" }, 409);
        finishSyncedAvailableModelsWrite();
        invalidateDbCache("connections");
        return c.json({ success: true, syncedModels: discovered.models.length });
      }
      if (conn.provider === "claude") {
        if (conn.isActive === false) return c.json({ error: "Connection is inactive" }, 409);
        const expires = conn.tokenExpiresAt ?? conn.expiresAt;
        const due = expires && Date.now() >= Date.parse(expires) - 60000;
        const refreshed = due ? await getAccessToken(conn.provider, {
          accessToken: conn.accessToken, refreshToken: conn.refreshToken,
          expiresAt: conn.tokenExpiresAt ?? conn.expiresAt,
          connectionId: id, providerSpecificData: conn.providerSpecificData,
        }, { warn: () => {}, error: () => {} }, null,
        async (credentials) => {
          if (await updateProviderCredentials(id, credentials as Record<string, unknown>) === false) {
            throw new Error("Failed to persist refreshed credentials");
          }
        }) : conn;
        const token = refreshed?.accessToken;
        if (!token) return c.json({ error: "Connection requires authentication" }, 409);
        const { getClaudeCliHeaders } = await import("../open-sse/config/providers/shared.ts");
        const response = await (deps.fetch ?? globalThis.fetch)(
          "https://api.anthropic.com/v1/models?limit=1000",
          { headers: { ...getClaudeCliHeaders(), Authorization: `Bearer ${token}`, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(20000) },
        );
        if (!response.ok) return c.json({ error: "Upstream model catalog request failed", upstreamStatus: response.status }, 502);
        const payload = await response.json() as any;
        // Anthropic /v1/models returns data[].id (+ display_name). An empty/malformed answer must not erase last-good state.
        if (!Array.isArray(payload?.data) || payload.data.length === 0 ||
            (payload.has_more !== undefined && payload.has_more !== false) ||
            payload.data.some((m: any) => typeof m?.id !== "string" || !m.id.trim())) {
          return c.json({ error: "Upstream model catalog is empty or malformed" }, 502);
        }
        const models = normalizeSyncedAvailableModels(
          payload.data.map((m: any) => ({ id: m.id, name: typeof m.display_name === "string" ? m.display_name : m.id })),
          conn.provider,
        );
        let published = false;
        db.immediate(() => {
          const current = db.prepare("SELECT value FROM key_value WHERE namespace = 'codexSyncFence' AND key = ?").get(id) as { value: string } | undefined;
          const active = db.prepare("SELECT is_active FROM provider_connections WHERE id = ? AND provider = ?").get(id, conn.provider) as { is_active: number } | undefined;
          if (current?.value !== fence || active?.is_active !== 1) return;
          // The connection validator also checks local effort aliases. Keep only
          // aliases whose base still belongs to this account's fresh catalog.
          const key = `${conn.provider}:${id}`;
          const previous = db.prepare("SELECT value FROM key_value WHERE namespace = 'syncedAvailableModels' AND key = ?").get(key) as { value: string } | undefined;
          const listed = new Set(models.map(model => model.id));
          if (previous) {
            for (const model of normalizeSyncedAvailableModels(JSON.parse(previous.value), 'claude')) {
              const { baseModel, effort } = splitClaudeEffortSuffix(model.id);
              if (effort && listed.has(baseModel) && !listed.has(model.id)) models.push(model);
            }
          }
          db.prepare("INSERT OR REPLACE INTO key_value(namespace,key,value) VALUES ('syncedAvailableModels',?,?)").run(key, JSON.stringify(models));
          markCatalogSynced(db, id);
          published = true;
        });
        if (!published) return c.json({ error: "Synchronization superseded or inactive" }, 409);
        finishSyncedAvailableModelsWrite();
        invalidateDbCache("connections");
        return c.json({ success: true, syncedModels: models.length });
      }
      if (conn.provider !== "codex") return c.json({ error: "Model sync is not supported for this provider" }, 422);
      if (conn.isActive === false) return c.json({ error: "Connection is inactive" }, 409);
      const expires = conn.tokenExpiresAt ?? conn.expiresAt;
      const due = expires && Date.now() >= Date.parse(expires) - 60000;
      const refreshed = due ? await getAccessToken("codex", {
        accessToken: conn.accessToken, refreshToken: conn.refreshToken,
        expiresAt: conn.tokenExpiresAt ?? conn.expiresAt,
        connectionId: id, providerSpecificData: conn.providerSpecificData,
      }, { warn: () => {}, error: () => {} }, null,
      async (credentials) => {
        if (await updateProviderCredentials(id, credentials as Record<string, unknown>) === false) {
          throw new Error("Failed to persist refreshed credentials");
        }
      }) : conn;
      const token = refreshed?.accessToken;
      if (!token) return c.json({ error: "Connection requires authentication" }, 409);
      const headers: Record<string, string> = {
        ...getCodexBackendIdentityHeaders(), Authorization: `Bearer ${token}`, Accept: "application/json",
      };
      const workspace = conn.providerSpecificData?.workspaceId;
      if (typeof workspace === "string" && workspace) headers["chatgpt-account-id"] = workspace;
      const response = await (deps.fetch ?? globalThis.fetch)(
        `https://chatgpt.com/backend-api/codex/models?client_version=${encodeURIComponent(getCodexClientVersion())}`,
        { headers, redirect: "error", signal: AbortSignal.timeout(20000) },
      );
      if (!response.ok) return c.json({ error: "Upstream model catalog request failed", upstreamStatus: response.status }, 502);
      const payload = await response.json() as any;
      // Codex uses models[].slug, NOT OpenAI's data[].id. A bad/empty response must not erase last-good state.
      if (!Array.isArray(payload?.models) || payload.models.length === 0 ||
          payload.models.some((m: any) => typeof m?.slug !== "string" || !m.slug.trim())) {
        return c.json({ error: "Upstream model catalog is empty or malformed" }, 502);
      }
      let published = false;
      let count = 0;
      let usable = true;
      db.immediate(() => {
        const currentFence = db.prepare("SELECT value FROM key_value WHERE namespace = 'codexSyncFence' AND key = ?").get(id) as { value: string } | undefined;
        const active = db.prepare("SELECT is_active FROM provider_connections WHERE id = ? AND provider = 'codex'").get(id) as { is_active: number } | undefined;
        if (currentFence?.value !== fence || active?.is_active !== 1) return;
        const key = `codex:${id}`;
        const row = db.prepare("SELECT value FROM key_value WHERE namespace = 'syncedAvailableModels' AND key = ?").get(key) as { value: string } | undefined;
        let prior: ReturnType<typeof normalizeSyncedAvailableModels> = [];
        try {
          const parsed = JSON.parse(row?.value ?? "null");
          if (isKnownCodexCatalog(parsed)) prior = normalizeSyncedAvailableModels(parsed, "codex");
        } catch { /* unknown */ }
        const previous = new Map(prior.map(m => [m.id, m]));
        const models = payload.models.map((m: any) => ({
          id: m.slug, name: typeof m.display_name === "string" ? m.display_name : m.slug,
          supportedThinkingEfforts: Array.isArray(m.supported_reasoning_levels)
            ? m.supported_reasoning_levels.map((level: any) => level?.effort).filter((effort: unknown) => typeof effort === "string") : [],
          ...(typeof m.default_reasoning_level === "string" ? { defaultThinkingEffort: m.default_reasoning_level } : {}),
          ...(() => {
            const value = Number.isSafeInteger(m.context_window) && m.context_window > 0
              ? m.context_window : previous.get(m.slug)?.inputTokenLimit;
            return Number.isSafeInteger(value) && value! > 0 ? { inputTokenLimit: value } : {};
          })(),
        })).filter((model: any) => !isCodexDiscoveryModelExcluded(model));
        if (!models.length) { usable = false; return; }
        const normalized = normalizeSyncedAvailableModels(models, "codex");
        count = normalized.length;
        const ids = new Set(normalized.map(m => m.id));
        db.prepare("INSERT OR REPLACE INTO key_value (namespace, key, value) VALUES ('syncedAvailableModels', ?, ?)").run(key, JSON.stringify(normalized));
        reconcileCodexContextWindowsInTransaction(prior.filter(m => !ids.has(m.id)).map(m => m.id));
        markCatalogSynced(db, id);
        published = true;
      });
      if (!usable) return c.json({ error: "Upstream model catalog has no usable models" }, 502);
      if (!published) return c.json({ error: "Synchronization superseded or inactive" }, 409);
      finishSyncedAvailableModelsWrite();
      invalidateDbCache("connections");
      return c.json({ success: true, syncedModels: count });
    } catch {
      // Never expose credentials or upstream bodies in admin errors.
      return c.json({ error: "Model catalog synchronization failed" }, 502);
    } finally {
      try {
        if (fence) getDbInstance().prepare("DELETE FROM key_value WHERE namespace = 'codexSyncFence' AND key = ? AND value = ?").run(id, fence);
      } finally { inFlight.delete(id); }
    }
  });
  return api;
}
