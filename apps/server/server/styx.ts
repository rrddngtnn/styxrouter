// StyxRouter Hono+Bun entrypoint.
// Thin HTTP layer; routing/dispatch logic lives in open-sse.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { extendQuotaSyncTimeout } from "./quotaSyncTimeout.ts";
import { startBunHost } from "./hostShutdown.ts";
import { servePanel } from "./panel.ts";
import { handleChat, markExactTargetProbe } from "../src/sse/handlers/chat.ts";
import { sanitizeProbeError, readBoundedProbeJson, sanitizeProbeOutput, isCompletedProbeChoice } from "./modelProbeResult.ts";
import { runWithPanelProbeLogContext } from "../src/lib/panelProbeLogContext.ts";
import { initTranslators } from "../open-sse/translator/index.ts";
import { getProviderConnectionById, getProviderConnections } from "../src/lib/db/providers.ts";
import { SPECIALTY_PROVIDERS } from "./specialty.ts";
import { REGISTRY } from "../open-sse/config/providers/index.ts";
import { getProviderLabel } from "../src/shared/constants/providers.ts";
import { getSettings, getSettingsSnapshot } from "../src/lib/db/settings.ts";
import { accountRoutingView } from "../src/domain/accountRouting.ts";
import { PROVIDERS as OAUTH_PROVIDERS } from "../src/lib/oauth/providers/index.ts";
import { getCombos } from "../src/lib/db/combos.ts";
import { getApiKeys } from "../src/lib/db/apiKeys.ts";
import { getRequestDetailLogs } from "../src/lib/db/detailedLogs.ts";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog.ts";
import { codexModels } from "./codexModels.ts";
import { gatewayCatalog, usesGatewayCatalog } from "./gatewayCatalog.ts";

import { createModelMetadataApi, type ModelMetadataEnv } from "./modelMetadata.ts";
import { authLogin, authLogout, authStatus, requireAuth, foreignOrigin } from "./auth.ts";
import { createAdminApi } from "./admin.ts";
import { createAdminApi2 } from "./admin2.ts";
import { createOAuthApi } from "./oauth.ts";
import { createUpstreamApi } from "./upstream.ts";
import { createBackupsApi, startBackupScheduler } from "./backups.ts";
import { createV1Api } from "./v1.ts";
import { startProviderLimitsAutoSync } from "./providerLimitsSync.ts";
import { startSessionAccountAffinityCleanup } from "../src/lib/db/sessionAccountAffinity.ts";
import { createModelSyncApi } from "./modelSync.ts";
import { createProviderModelsApi, isExplicitProviderModel, accountProbeCapability } from "./providerModels.ts";
import { createRoutingTraceApi } from "./routingTrace.ts";
import { executeTokenHealthPass, tokenSchedulerHealth } from "./tokenSchedulerHealth";
import { createProcessHealthApi } from "./processHealth.ts";
import { createStorageHealthApi } from "./storageHealth.ts";
import { startModelSyncScheduler } from "../src/shared/services/modelSyncScheduler.ts";

const app = new Hono<ModelMetadataEnv>();
// Registered first so it runs before every route below, including the mounted sub-app.
app.use("*", requireAuth);
app.route("/api/process-health", createProcessHealthApi());
app.route("/api/storage-health", createStorageHealthApi());
app.route("/api/routing/trace", createRoutingTraceApi());
app.route("/api/model-metadata", createModelMetadataApi());

// Root `/` redirects to the panel so a bare domain hit lands somewhere useful
// instead of returning Hono's default 404. Keep this before any wildcard
// handlers so it wins the match.
app.get("/", (c) => c.redirect("/panel/", 302));

const startedAt = Date.now();

let translatorsReady: Promise<unknown> | null = null;
function ensureTranslators() {
  if (!translatorsReady) translatorsReady = Promise.resolve(initTranslators());
  return translatorsReady;
}

const runtimeHost = process.versions.bun ? "hono-bun" : "hono-node";

app.get("/api/health", (c) => c.json({ ok: true, host: runtimeHost, version: "styx-0.1" }));

// Dashboard health card expects uptime + version
app.get("/api/health/ping", (c) =>
  c.json({
    ok: true,
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
    version: "styx-0.1",
  })
);

// Panel auth: real password login, JWT session cookie (see ./auth.ts).
app.get("/api/auth/status", authStatus);
app.post("/api/auth/logout", authLogout);
app.post("/api/auth/login", authLogin);

// Providers list: joins registry metadata with live DB connections.
// Shape matches spike/styx-panel's Provider interface. No credentials returned.
app.get("/api/providers", async (c) => {
  // The column list is applied as camelCase keys (testStatus), which is what /api/connections returns too.
  const rows = (await getProviderConnections({}, undefined, undefined, [
    "provider",
    "test_status",
  ])) as Array<{ provider: string; testStatus?: string | null; test_status?: string | null }>;
  const liveByProvider = new Map<string, { active: number; total: number }>();
  for (const r of rows) {
    const slot = liveByProvider.get(r.provider) ?? { active: 0, total: 0 };
    slot.total += 1;
    if ((r.testStatus ?? r.test_status) === "active") slot.active += 1;
    liveByProvider.set(r.provider, slot);
  }
  const providers = Object.entries({ ...SPECIALTY_PROVIDERS, ...REGISTRY })
    .filter(([id, entry]) => entry.id === id)
    .map(([id, entry]) => {
      const live = liveByProvider.get(id);
      const authType = entry.authType ?? "none";
      const baseModes = Array.isArray(entry.authModes)
        ? [...entry.authModes]
        : authType !== "none"
          ? [authType]
          : [];
      const hasOauth = Boolean((OAUTH_PROVIDERS as Record<string, any>)[toOauthKey(id)]?.requestDeviceCode);
      const authModes = hasOauth && !baseModes.includes("oauth") ? ["oauth", ...baseModes] : baseModes;
      return {
        id,
        name: getProviderLabel(id, entry.displayName),
        displayName: getProviderLabel(id, entry.displayName),
        vendor: entry.vendor ?? null,
        category: entry.category ?? null,
        authType,
        authModes,
        enabled: !!live && live.total > 0,
        healthy: !!live && live.active > 0,
        accounts: live?.total ?? 0,
        activeAccounts: live?.active ?? 0,
      };
    });
  return c.json({ providers, accountRouting: accountRoutingView(getSettingsSnapshot()) });
});

// Settings read-only passthrough (Settings page displays as JSON for now).
app.get("/api/settings", async (c) => {
  try {
    const snapshot = getSettingsSnapshot();
    const { password: _hash, oidcClientSecret: _secret, ...settings } = snapshot.settings;
    return c.json({ ...settings, accountRouting: accountRoutingView(snapshot) });
  } catch (e: any) {
    return c.json({ error: String(e?.message || e) }, 500);
  }
});

// /api/usage/analytics is served by the upstream route module (see ./upstream.ts): summary, daily trend and breakdowns.

// Routing/Keys/Activity readers backed by real DB queries. Shape matches the
// panel's useFetch<Row>() interfaces. Credentials never leave the server.
app.get("/api/routing/combos", async (c) => {
  try {
    const combos = await getCombos();
    return c.json({
      combos: combos.map((cb: any) => ({
        id: cb.id,
        name: cb.name,
        strategy: cb.strategy ?? "priority",
        provider: cb.providerDefault ?? cb.provider ?? null,
        model: cb.modelDefault ?? cb.model ?? null,
        enabled: cb.isActive ?? cb.enabled ?? true,
        steps: Array.isArray(cb.models) ? cb.models.length : 0,
        models: Array.isArray(cb.models) ? cb.models : [],
      })),
    });
  } catch (e: any) {
    return c.json({ combos: [], error: String(e?.message || e) });
  }
});

const clampLimit = (raw: string | undefined, fallback: number, max = 500) => {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
};

app.get("/api/keys", async (c) => {
  try {
    const limit = clampLimit(c.req.query("limit"), 100, 500);
    const keys = await getApiKeys(limit, 0);
    return c.json({
      keys: keys.map((k: any) => ({
        id: k.id,
        name: k.name,
        prefix: k.keyPrefix ?? k.prefix ?? null,
        createdAt: k.createdAt ?? null,
        lastUsedAt: k.lastUsedAt ?? null,
        modelRestrictions: k.allowedModels ?? null,
        allowedModels: k.allowedModels ?? [],
        allowedConnections: k.allowedConnections ?? [],
        noLog: Boolean(k.noLog),
        usageLimitEnabled: Boolean(k.usageLimitEnabled),
        dailyUsageLimitUsd: k.dailyUsageLimitUsd ?? null,
        weeklyUsageLimitUsd: k.weeklyUsageLimitUsd ?? null,
        maxRequestsPerDay: k.maxRequestsPerDay ?? null,
        maxRequestsPerMinute: k.maxRequestsPerMinute ?? null,
        isActive: k.isActive !== false && !k.revokedAt,
        revokedAt: k.revokedAt ?? null,
      })),
    });
  } catch (e: any) {
    return c.json({ keys: [], error: String(e?.message || e) });
  }
});

app.get("/api/activity", (c) => {
  try {
    const limit = clampLimit(c.req.query("limit"), 50, 500);
    const rows = getRequestDetailLogs(limit, 0);
    return c.json({
      entries: rows.map((r: any) => ({
        id: r.id,
        ts: r.timestamp ?? r.createdAt ?? null,
        method: r.method ?? "POST",
        path: r.path ?? "/v1/chat/completions",
        provider: r.provider ?? null,
        model: r.model ?? null,
        status: r.statusCode ?? r.status ?? null,
        latencyMs: r.latencyMs ?? null,
        errorCode: r.errorCode ?? null,
      })),
    });
  } catch (e: any) {
    return c.json({ entries: [], error: String(e?.message || e) });
  }
});

// Admin writes (keys, combos). GET readers for the same paths stay in this file.
app.route("/api", createAdminApi());
app.route("/api", createAdminApi2());
app.route("/api", createProviderModelsApi());

let panelProbeActive = false;
let panelProbeNextAt = 0;

import { getModelProbePolicy } from "./modelProbePolicy.ts";
// Session-only, fixed-prompt model probe. Never forward client headers, options,
// or upstream response bodies; this is not a general-purpose inference API.
app.post("/api/model-test", bodyLimit({ maxSize: 1024, onError: c => c.json({ error: "Request too large" }, 413) }), async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.req.header("origin") || foreignOrigin(c) || c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "Cross-origin request refused" }, 403);
  // Without an explicit public origin, require an exact scheme/host match.
  // TLS-terminating proxies must set STYX_TRUSTED_PUBLIC_ORIGIN.
  if (process.env.STYX_TRUSTED_PUBLIC_ORIGIN === undefined && c.req.header("origin") !== new URL(c.req.url).origin) return c.json({ error: "Cross-origin request refused" }, 403);
  if (!(c.req.header("content-type") || "").toLowerCase().startsWith("application/json")) return c.json({ error: "Invalid request" }, 400);
  const input = await c.req.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["model", "connectionId"].includes(key)) || (input.connectionId !== undefined && (typeof input.connectionId !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(input.connectionId))) || typeof input.model !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.:+@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:+@-]*)+$/.test(input.model) || input.model.length > 256) return c.json({ error: "Invalid model" }, 400);
  const failure = (status: string, error: string, httpStatus: number) => input.connectionId !== undefined
    ? { ok: false, status, error, httpStatus, connectionId: input.connectionId, model: input.model, observedAt: new Date().toISOString() }
    : { ok: false };
  if (panelProbeActive || Date.now() < panelProbeNextAt) {
    c.header("Retry-After", String(Math.max(1, Math.ceil((panelProbeNextAt - Date.now()) / 1000))));
    return c.json(failure(panelProbeActive ? "probe_busy" : "probe_cooldown", panelProbeActive ? "probe_busy" : "probe_cooldown", 429), 429);
  }
  const probePolicy = getModelProbePolicy(input.model);
  panelProbeActive = true;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<Response>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(c.json(failure("timeout", "Probe timed out", 504), 504));
    }, probePolicy.timeoutMs);
  });
  const work = (async () => {
  try {
    let account: any = null;
    if (input.connectionId !== undefined) {
      account = await getProviderConnectionById(input.connectionId);
      if (!account || !account.isActive) return c.json(failure("unavailable", "account_unavailable", 400), 400);
      const capability = await accountProbeCapability(account.provider, input.model, account.id);
      if (!capability.supported) return c.json(failure("unsupported", capability.reason, 400), 400);
    }
    if (!(await isExplicitProviderModel(input.model, !!account))) return c.json(input.connectionId ? failure("unsupported", "Invalid model inventory", 400) : { error: "Invalid model" }, 400);
    if (controller.signal.aborted) return c.json({ ok: false }, 504);
    panelProbeNextAt = Date.now() + 5000;
    await ensureTranslators();
    const body = { model: input.model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: probePolicy.maxTokens, stream: false };
    if (controller.signal.aborted) return c.json({ ok: false }, 504);
    const request = new Request(new URL("/v1/chat/completions", c.req.url), { method: "POST", headers: { "content-type": "application/json", ...(account ? { "x-styx-connection": account.id } : {}) }, body: JSON.stringify(body), signal: controller.signal });
    markExactTargetProbe(request, input.model);
    const response = await runWithPanelProbeLogContext(() => handleChat(request as any, null, body));
    if (!response.ok) {
      const detail = account ? await readBoundedProbeJson(response, controller.signal).catch(() => null) : null;
      const raw = detail?.error?.message ?? detail?.error;
      const message = typeof raw === "string" ? sanitizeProbeError(raw, [account?.apiKey, account?.accessToken, account?.refreshToken, account?.idToken]) : "Inference failed";
      return c.json(failure(response.status === 429 ? "inference_rate_limited" : "failed", message, response.status), response.status as any);
    }
    const result = await readBoundedProbeJson(response, controller.signal).catch(() => null) as any;
    if (!result || result.error || !Array.isArray(result.choices) || !result.choices.some((choice: any) => choice?.message?.role === "assistant")) return c.json(failure("failed", "Invalid inference response", 502), 502);
    if (account) {
      const choice = result.choices.find((choice: any) => choice?.message?.role === "assistant");
      if (!isCompletedProbeChoice(choice)) return c.json(failure("failed", "incomplete_completion", 502), 502);
      const output = sanitizeProbeOutput(choice.message.content, [account.apiKey, account.accessToken, account.refreshToken, account.idToken]);
      const usage: Record<string, number> = {};
      for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) if (Number.isSafeInteger(result.usage?.[key]) && result.usage[key] >= 0) usage[key] = result.usage[key];
      return c.json({ ok: true, status: "success", connectionId: account.id, model: input.model, output, finishReason: choice.finish_reason, usage: Object.keys(usage).length ? usage : null, observedAt: new Date().toISOString() });
    }
    return c.json({ ok: true });
  } catch {
    return c.json(failure("failed", "Probe failed", 500), 500);
  } finally {
    clearTimeout(timer);
    panelProbeActive = false;
  }
  })();
  return Promise.race([work, timeout]);
});

const listModels = (c: { req: { url: string; raw: Request } }) => {
  if (usesGatewayCatalog(c.req.raw)) return gatewayCatalog(c.req.raw);
  const url = new URL(c.req.url);
  url.pathname = "/v1/models";
  if (!url.searchParams.has("configuredOnly")) url.searchParams.set("configuredOnly", "true");
  return getUnifiedModelsResponse(new Request(url, c.req.raw));
};

app.get("/v1/models", listModels);

app.get("/v1/codex/models", (c) => codexModels(c.req.raw));

// Anthropic- and Responses-style entry points, same gate and dispatcher as chat completions.
app.route("/v1", createV1Api(ensureTranslators));

app.post("/v1/chat/completions", async (c) => {
  await ensureTranslators();
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return c.json({ error: { message: "Request body must be a JSON object", type: "invalid_request_error" } }, 400);
  }
  try {
    const response = await handleChat(c.req.raw as any, null, body);
    return response;
  } catch (e: any) {
    console.error("[STYX]", e?.stack || e);
    return c.json({ error: { message: String(e?.message || e), type: "internal_error" } }, 500);
  }
});

// Operator migration from an StyxRouter install. Re-encrypts credential
// fields in the target SQLite DB under the StyxRouter salt. Loopback-only
// so the secret never leaves the host. A backup is written before the
// first mutation; dry-run skips the backup and the write.
app.post("/api/admin/migrate-from-styx", async (c) => {
  // Strict direct-loopback guard — never trust spoofable X-Forwarded-For headers.
  const peer = c.env?.peerAddress;
  const forwarded = [...c.req.raw.headers.keys()].some(
    (k) => k === "forwarded" || k.startsWith("x-forwarded-") || k === "x-real-ip"
  );
  const host = (c.req.header("host") || "").split(":")[0];
  if (
    !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer ?? "") ||
    forwarded ||
    !["127.0.0.1", "localhost", "[::1]"].includes(host)
  ) {
    return c.json({ error: "loopback only" }, 403);
  }
  const body = await c.req.json().catch(() => ({}) as any);
  const srcDb: string = body.srcDb || "";
  const srcSecret: string = body.srcSecret || "";
  const dryRun: boolean = !!body.dryRun;
  const OLD_SALT = body.oldSalt || "styx-field-encryption-v1";
  const NEW_SALT = body.newSalt || "styx-field-encryption-v1";
  if (!srcDb || !srcSecret) return c.json({ error: "srcDb and srcSecret required" }, 400);

  const { scryptSync, createCipheriv, createDecipheriv, randomBytes } = await import("crypto");
  const fs = await import("fs");
  const { tryOpenSync } = await import("../src/lib/db/adapters/driverFactory.ts");

  if (!fs.existsSync(srcDb)) return c.json({ error: `not found: ${srcDb}` }, 400);

  // Backup (unless dry-run)
  let backup: string | null = null;
  if (!dryRun) {
    backup = `${srcDb}.pre-styx-${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15)}Z`;
    fs.copyFileSync(srcDb, backup);
  }

  const srcKey = scryptSync(srcSecret, OLD_SALT, 32);
  const dstKey = scryptSync(srcSecret, NEW_SALT, 32);

  function decrypt(enc: string, key: Buffer): Buffer {
    const [, , iv, ct, tag] = enc.split(":");
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"), { authTagLength: 16 });
    d.setAuthTag(Buffer.from(tag, "hex"));
    return Buffer.concat([d.update(Buffer.from(ct, "hex")), d.final()]);
  }
  function encrypt(plain: Buffer, key: Buffer): string {
    const iv = randomBytes(16);
    const cp = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    const ct = Buffer.concat([cp.update(plain), cp.final()]);
    const tag = cp.getAuthTag();
    return `enc:v1:${iv.toString("hex")}:${ct.toString("hex")}:${tag.toString("hex")}`;
  }

  const db = tryOpenSync(srcDb);
  if (!db) return c.json({ error: "could not open sqlite database" }, 500);
  const FIELDS = ["api_key", "access_token", "refresh_token", "id_token"];
  const rows = db.prepare(`SELECT rowid, ${FIELDS.join(", ")} FROM provider_connections`).all() as any[];
  let migrated = 0, failed = 0, skipped = 0;
  for (const row of rows) {
    const updates: Record<string, string> = {};
    for (const f of FIELDS) {
      const val = row[f];
      if (!val || !String(val).startsWith("enc:v1:")) continue;
      try {
        const plain = decrypt(val, srcKey);
        updates[f] = dryRun ? "" : encrypt(plain, dstKey);
      } catch {
        failed++;
      }
    }
    if (!Object.keys(updates).length) { skipped++; continue; }
    if (!dryRun) {
      const sets = Object.keys(updates).map((k) => `${k}=@${k}`).join(", ");
      db.prepare(`UPDATE provider_connections SET ${sets} WHERE rowid=@rowid`).run({ ...updates, rowid: row.rowid });
    }
    migrated++;
  }
  db.close();
  return c.json({ migrated, failed, skipped, backup, dryRun });
});

// OAuth device-flow proxy. Panel calls POST /api/oauth/<id>/init to get an
// authUrl + state (so the user opens the browser), then polls /poll until a
// token lands or the request expires. On success the token is encrypted and
// stored as a provider_connections row so dispatch picks it up with no manual
// JWT paste. Only providers whose module exports requestDeviceCode+pollToken
// are supported; unknown ids return 404.
// Some flows return extra per-session secrets in the init response (e.g. Z.ai's
// _zcodePollToken) — those are kept server-side in deviceFlows, never sent to
// the browser, and re-attached on poll.
const deviceFlows = new Map<
  string,
  {
    expiresAt: number;
    extras?: Record<string, unknown>;
    completed?: boolean;
    error?: string;
    polling?: boolean;
    intervalMs?: number;
    nextPollAt?: number;
  }
>();

async function stepDeviceFlowPoll(providerId: string, state: string, name?: string | null) {
  const mod = (OAUTH_PROVIDERS as Record<string, any>)[toOauthKey(providerId)];
  if (!mod?.pollToken) {
    return { status: 404 as const, body: { error: `oauth not supported for provider '${providerId}'` } };
  }
  const flow = deviceFlows.get(state);
  if (flow?.completed) return { status: 200 as const, body: { ok: true } };
  if (flow?.error) return { status: 400 as const, body: { error: flow.error } };
  if (flow?.polling) return { status: 200 as const, body: { pending: true } };
  if (flow?.nextPollAt && Date.now() < flow.nextPollAt) {
    return { status: 200 as const, body: { pending: true } };
  }
  if (flow) flow.polling = true;
  try {
    const res = await mod.pollToken(mod.config, state, flow?.extras);
    const errCode = res?.data?.error;
    if (errCode === "slow_down") {
      if (flow) {
        flow.intervalMs = (flow.intervalMs ?? 3000) + 5000;
        flow.nextPollAt = Date.now() + flow.intervalMs;
      }
      return { status: 200 as const, body: { pending: true } };
    }
    if (!res?.ok || errCode === "authorization_pending") {
      if (flow) {
        flow.nextPollAt = Date.now() + (flow.intervalMs ?? 3000);
      }
      return { status: 200 as const, body: { pending: true } };
    }
    if (errCode || !res?.data?.access_token) {
      const errMsg = res?.data?.error_description || errCode || "oauth authorization failed";
      if (flow) flow.error = String(errMsg);
      return { status: 400 as const, body: { error: errMsg } };
    }
    const { createProviderConnection } = await import("../src/lib/db/providers.ts");
    const canonicalProvider = providerId === "zai" ? "glm" : providerId;
    const expiresAt = res.data.expires_in
      ? new Date(Date.now() + res.data.expires_in * 1000).toISOString()
      : null;
    await createProviderConnection({
      provider: canonicalProvider,
      name: name || `${canonicalProvider}-${Date.now().toString(36).slice(-6)}`,
      authType: "oauth",
      accessToken: res.data.access_token,
      refreshToken: res.data.refresh_token || null,
      expiresAt,
      tokenExpiresAt: expiresAt,
      providerSpecificData: res.data.provider_specific_data || null,
      isActive: 1,
      testStatus: "active",
    } as any);
    if (flow) {
      flow.completed = true;
      flow.expiresAt = Math.min(flow.expiresAt, Date.now() + 60_000);
    }
    return { status: 200 as const, body: { ok: true } };
  } finally {
    if (flow) flow.polling = false;
  }
}

function pruneDeviceFlows(now = Date.now()) {
  for (const [k, v] of deviceFlows) {
    if (now >= v.expiresAt + 60_000) deviceFlows.delete(k);
  }
}

app.post("/api/oauth/:providerId/init", async (c) => {
  pruneDeviceFlows();
  const providerId = c.req.param("providerId");
  const mod = (OAUTH_PROVIDERS as Record<string, any>)[toOauthKey(providerId)];
  if (!mod?.requestDeviceCode) {
    return c.json({ error: `oauth not supported for provider '${providerId}'` }, 404);
  }
  try {
    const dc = await mod.requestDeviceCode(mod.config);
    const {
      device_code: _dc,
      verification_uri: _vu,
      verification_uri_complete: _vuc,
      authUrl: _au,
      user_code: _uc,
      expires_in: _ei,
      interval: _iv,
      ...flowExtras
    } = dc as Record<string, unknown>;
    const state = String(dc.device_code);
    const expiresInSec = Number(dc.expires_in) || 300;
    const intervalSec = Math.max(3, Number(dc.interval) || 3);
    const expiresAt = Date.now() + expiresInSec * 1000;
    deviceFlows.set(state, {
      expiresAt,
      intervalMs: intervalSec * 1000,
      nextPollAt: 0,
      extras: Object.keys(flowExtras).length > 0 ? flowExtras : undefined,
    });
    if (mod.pollToken && !process.env.BUN_TEST) {
      const timer = setInterval(async () => {
        const entry = deviceFlows.get(state);
        if (!entry || entry.completed || entry.error || Date.now() >= entry.expiresAt) {
          clearInterval(timer);
          return;
        }
        try {
          await stepDeviceFlowPoll(providerId, state);
        } catch {
          // ignore transient network errors during background poll
        }
      }, intervalSec * 1000);
      timer.unref?.();
    }
    return c.json({
      providerId,
      authUrl: dc.verification_uri_complete ?? dc.verification_uri ?? dc.authUrl ?? null,
      state,
      userCode: dc.user_code ?? null,
      expiresIn: dc.expires_in ?? null,
      interval: dc.interval ?? 5,
    });
  } catch (e: any) {
    return c.json({ error: String(e?.message || e) }, 500);
  }
});

app.get("/api/oauth/:providerId/poll", async (c) => {
  const providerId = c.req.param("providerId");
  const state = c.req.query("state");
  const name = c.req.query("name");
  if (!state) return c.json({ error: "state required" }, 400);
  try {
    const res = await stepDeviceFlowPoll(providerId, state, name);
    return c.json(res.body, res.status);
  } catch (e: any) {
    return c.json({ error: String(e?.message || e) }, 500);
  }
});

function toOauthKey(providerId: string): string {
  // registry id "codebuddy-intl" -> oauth map key "codebuddyIntl" (kebab -> camel)
  return providerId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

// Registered after the device-flow routes above on purpose: those win for /init and /poll; every other
// /api/oauth/* path is served by the upstream route modules.
app.route("/api", await createOAuthApi());
app.route("/api", await createUpstreamApi());
app.route("/api", createBackupsApi());
startBackupScheduler();
startProviderLimitsAutoSync();
// Hono boot replaces the former framework instrumentation lifecycle.
// The cleanup timer is unref'd and synchronous, so it cannot keep shutdown alive.
startSessionAccountAffinityCleanup();
app.route("/api", createModelSyncApi());
if (process.env.STYX_TEST_MODE !== "1" && !process.env.BUN_TEST) {
  startModelSyncScheduler(undefined, undefined, { revalidateCodexCatalogOnStartup: false });
}

const panelRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../panel");
app.use("/panel/*", servePanel(panelRoot));

const port = Number(process.env.PORT || 20128);
console.log(`StyxRouter :${port} (${process.versions.bun ? "Hono+Bun" : "Hono+Node"})`);

// ---------------------------------------------------------------------------
// Proactive token health (closes the gap from the host swap): the old
// Next.js instrumentation boot started tokenHealthCheckJob on a timer; the
// Hono host has no scheduler, so refresh only ran on-demand at dispatch —
// first request after expiry paid the refresh latency (or a 401).
//
// This interval re-implements the job directly: every 30 minutes, look at
// OAuth connections whose token_expires_at is within the refresh lead
// window (or already expired) and run the standard refresh pipeline with
// the same circuit breaker the dispatch path uses. Failures just log —
// dispatch-time refresh remains the fallback.
// Disabled when STYX_DISABLE_TOKEN_HEALTHCHECK=1 or STYX_TEST_MODE=1 so
// test/acceptance instances booted against a DB copy never rotate upstream
// single-use OAuth refresh tokens.
// ---------------------------------------------------------------------------
const TOKEN_HEALTH_INTERVAL_MS = 30 * 60 * 1000;
const tokenHealthDisabled =
  process.env.STYX_DISABLE_TOKEN_HEALTHCHECK === "1" ||
  process.env.STYX_DISABLE_TOKEN_HEALTHCHECK === "true" ||
  process.env.STYX_TEST_MODE === "1" ||
  Boolean(process.env.BUN_TEST);

async function runTokenHealthPass(): Promise<void> {
  if (tokenHealthDisabled) return;
  await executeTokenHealthPass();
}

if (!tokenHealthDisabled) {
  tokenSchedulerHealth.enabled = true;
  tokenSchedulerHealth.nextScheduledAt = Date.now() + 30_000;
  const intervalFirstAt = Date.now() + TOKEN_HEALTH_INTERVAL_MS;
  const tokenHealthTimer = setInterval(() => {
    tokenSchedulerHealth.nextScheduledAt = Date.now() + TOKEN_HEALTH_INTERVAL_MS;
    void runTokenHealthPass();
  }, TOKEN_HEALTH_INTERVAL_MS);
  tokenHealthTimer.unref?.(); // never hold the process open on its own
  // first pass shortly after boot (after the DB has settled)
  setTimeout(() => { tokenSchedulerHealth.nextScheduledAt = intervalFirstAt; void runTokenHealthPass(); }, 30_000).unref?.();
}

// Prime version-drift caches and apply persisted DB runtime settings at boot.
void (async () => {
  try {
    const settings = await getSettings();
    const { applyRuntimeSettings } = await import("../src/lib/config/runtimeSettings.ts");
    await applyRuntimeSettings(settings, { force: true, source: "startup" });
  } catch (e: any) {
    console.warn("[BOOT] applyRuntimeSettings failed:", e?.message || e);
  }
  if (process.env.STYX_TEST_MODE === "1" || process.env.BUN_TEST) return;
  try {
    const { getZcodeVersion } = await import("../open-sse/services/zcodeVersion.ts");
    await getZcodeVersion();
  } catch { /* fail-open — fallback version remains in effect */ }
})();

// Bun's default `export default { port, fetch }` binds to the IPv6 wildcard
// (`*:<port>`) only. Caddy's `reverse_proxy 127.0.0.1:<port>` and shell
// `curl 127.0.0.1:<port>` are IPv4-only, so without an explicit IPv4 hostname
// those probes fail even though the server is listening. Pin `0.0.0.0` to
// cover both IPv4 and IPv6 loopback traffic (dual-stack via mapped v6
// addresses when IPv6 is enabled on the host).
const config = {
  port, hostname: "0.0.0.0",
  fetch(
    request: Request,
    server?: {
      requestIP?(request: Request): { address: string } | null;
      timeout?(request: Request, seconds: number): void;
      incoming?: { socket?: { remoteAddress?: string } };
    }
  ) {
    extendQuotaSyncTimeout(request, server);
    const peerAddress = server?.requestIP?.(request)?.address ?? server?.incoming?.socket?.remoteAddress;
    return app.fetch(request, { peerAddress });
  },
};

// Direct Bun/Docker startup needs a server handle for stop(false). Do not
// also hand Bun a default fetch export to auto-serve a second listener.
const directBun = import.meta.main && Boolean(process.versions.bun);
if (directBun) startBunHost(config);
export default directBun ? undefined : config;
