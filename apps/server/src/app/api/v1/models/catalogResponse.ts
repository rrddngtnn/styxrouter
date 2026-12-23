/**
 * catalogResponse.ts — the tail of the /v1/models build: the post-filter chain and
 * the response envelope.
 *
 * Extracted from catalog.ts so the full catalog build and the quota-exclusive
 * short-circuit share one implementation. Two paths emitting the same envelope by
 * copy would drift; the quota path in particular silently lost the discovery
 * mirrors the first time it was written as a duplicate.
 */

import { appendNoThinkingVariants } from "@styxrouter/open-sse/utils/noThinkingAlias";
import { appendClaudeEffortVariants } from "@styxrouter/open-sse/utils/claudeEffortVariants";
import { appendSyncedEffortVariants } from "@styxrouter/open-sse/utils/syncedEffortVariants";
import { appendCcDiscoveryAliases } from "@styxrouter/open-sse/utils/ccDiscoveryAliases";
import {
  appendFunctionalGatewayMirrors,
  isFunctionalGatewayMirror,
} from "@styxrouter/open-sse/utils/functionalGatewayMirrors";
import { isCcAliasGlobalEnabled, getCcAliasSettingsBulk } from "@/lib/db/ccDiscoveryAliases";
import { buildCcAliasPredicate } from "./ccAliasPredicate";
import {
  isFunctionalGatewayGlobalEnabled,
  getFunctionalGatewaySettingsBulk,
} from "@/lib/db/functionalGatewayMirrors";
import { buildFunctionalGatewayPredicate } from "./functionalGatewayPredicate";
import { getPassthroughProviders, REGISTRY } from "@styxrouter/open-sse/config/providerRegistry";
import { hasEligibleConnectionForModel } from "@/domain/connectionModelRules";
import { dedupeExactCatalogIds } from "./catalogDedupe";
import { sortCatalogModelsProviderGrouped } from "./catalogOrder";
import {
  disambiguateCatalogModelNames,
  enrichCatalogModelEntry,
  type CatalogEnrichmentSnapshot,
} from "@/lib/modelMetadataRegistry";
import { normalizeCatalogDisplayName } from "@/lib/catalogDisplayName";
import { createModelCapabilityResolutionSnapshot } from "@/lib/modelCapabilityResolutionSnapshot";
import { isModelCatalogNamesEnabled } from "@/shared/utils/featureFlags";
import { extractApiKey } from "@/sse/services/auth";
import { maybeOmitCatalogModelName } from "./catalogHelpers";
import { isCompactEffortCatalog, isCodexModelCatalogClient } from "./catalogRequest";
import {
  ANTIGRAVITY_EFFORT_FAMILY,
  ANTIGRAVITY_EFFORT_MEMBERS,
  projectAntigravityFamilyMetadata,
} from "./antigravityEffortCatalog";
import {
  CATALOG_SYNTHESIZED_CODEX_ALIAS,
  compactEffortAliases,
  markStaticEffortAliases,
  resolveStaticCatalogEffortAlias,
} from "@styxrouter/open-sse/services/catalogEffortContract.ts";

/**
 * Post-filter chain applied AFTER the API-key filter, so variants and mirrors are
 * only derived from models the caller may actually see.
 *
 * Shared by the full build and by the quota-exclusive short-circuit: the quota path
 * returns early, but it still owes the caller these steps — the discovery mirrors in
 * particular are what let Claude Code see a quota pool's models at all.
 */
export async function applyCatalogPostFilters(
  request: Request,
  models: Array<Record<string, any>>,
  ctx: {
    connections: any;
    prefixMode: string;
    aliasToProviderId: Record<string, string>;
    hideNoThinkVariants?: boolean;
    codexLiteralSyncedIds?: ReadonlySet<string>;
  }
): Promise<Array<Record<string, any>>> {
  const yieldTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const compact = isCompactEffortCatalog(request);
  let finalModels = models;

  // variants are only generated for surviving models.
  if (new URL(request.url).searchParams.get("configuredOnly") === "true") {
    finalModels = finalModels.filter((m) => {
      if (!m.root) return true;
      return hasEligibleConnectionForModel(ctx.connections, m.root);
    });
  }

  const scopedCodexTiers = new Map<string, readonly string[]>();
  for (const row of finalModels) {
    if (
      row.owned_by === "codex" &&
      (!row.type || row.type === "chat") &&
      typeof row.id === "string" &&
      Array.isArray(row.capabilities?.effort_tiers)
    ) {
      scopedCodexTiers.set(row.id, row.capabilities.effort_tiers);
    }
  }

  const resolveStaticAlias = (row: Record<string, any>) => {
    if (
      typeof row.owned_by !== "string" ||
      typeof row.root !== "string" ||
      typeof row.id !== "string" ||
      !(row.id === row.root || row.id.endsWith(`/${row.root}`))
    ) {
      return null;
    }
    const prefix = row.id.slice(0, -row.root.length);
    const resolved = resolveStaticCatalogEffortAlias(row.owned_by, row.root, {
      scopedTiers:
        row.owned_by === "codex"
          ? (candidate) => scopedCodexTiers.get(prefix + candidate)
          : undefined,
      literalIds: row.owned_by === "codex" ? ctx.codexLiteralSyncedIds : undefined,
    });
    if (!resolved) return null;
    return {
      baseId: prefix + resolved.baseModel,
      effort: resolved.effort,
      disablesThinking: resolved.disablesThinking,
    };
  };

  const namesById = new Map(finalModels.map((row) => [row.id, row.name]));
  finalModels = finalModels.flatMap((row) => {
    if (!Reflect.get(row, CATALOG_SYNTHESIZED_CODEX_ALIAS)) return [row];
    const alias = resolveStaticAlias(row);
    if (!alias || !namesById.has(alias.baseId)) return [];
    return [row.custom ? row : { ...row, name: namesById.get(alias.baseId) }];
  });
  if (compact) {
    finalModels = compactEffortAliases(finalModels, resolveStaticAlias);
  } else {
    finalModels = markStaticEffortAliases(finalModels, resolveStaticAlias);
  }

  // #9147: the variant-append passes each walk the full model list (O(n) per pass),
  // so a catalog-scale build must not run all of them in one synchronous stretch.
  // Yield once between the expensive passes to let the event loop breathe.
  await yieldTurn();

  // Advertise Claude reasoning-effort variants (claude/<model>-{low,medium,high[,xhigh]}).
  // Derived from the already key-filtered list so a variant only appears when its real
  // model is permitted. Runs before the no-thinking pass: the gateway already routes these
  // suffixed ids (claudeEffortVariant.ts), this just makes them selectable in catalog-only
  // clients (OpenCode) that can't set a reasoning_effort config the way VS Code does.
  // Compact mode omits synthetic compatibility aliases.
  if (!compact) {
    finalModels = appendClaudeEffortVariants(
      finalModels,
      ctx.prefixMode === "canonical" ? ctx.aliasToProviderId : undefined
    );
  }

  // Advertise no-thinking gateway variants (Fase 8.1). Derived from the already
  // key-filtered list, so a variant only appears when its real model is permitted.
  // #9418: skip when hideNoThinkVariants is on — the ids are still routable when
  // sent explicitly, just not advertised in the catalog.
  // Compact mode omits synthetic compatibility aliases.
  if (!compact && !ctx.hideNoThinkVariants) {
    const sources = finalModels.filter((entry) => !Reflect.get(entry, ANTIGRAVITY_EFFORT_FAMILY));
    const derived = appendNoThinkingVariants(
      sources,
      ctx.prefixMode === "canonical" ? ctx.aliasToProviderId : undefined
    );
    if (derived.length > sources.length) {
      finalModels = [...finalModels, ...derived.slice(sources.length)];
    }
  }

  // Advertise `claude/<id>` discovery-mirror aliases so Claude Code's gateway
  // model discovery (which only lists `claude`/`anthropic`-prefixed ids) can see
  // every model this gate allows. Gated 3 levels deep (global > provider > model,
  // see ccDiscoveryAliases.ts) and default-off. Deliberately NOT filtered by model
  // `type` here — non-chat entries (embedding/image/etc.) get a mirror too; the
  // gate itself (default-off + explicit opt-in) is the operator's filter, not a
  // hardcoded type allowlist.
  const ccAliasGlobal = isCcAliasGlobalEnabled();
  const ccAliasSettings = getCcAliasSettingsBulk();
  if (ccAliasGlobal || ccAliasSettings.providers.size > 0 || ccAliasSettings.models.size > 0) {
    const allowAlias = buildCcAliasPredicate({
      global: ccAliasGlobal,
      providers: ccAliasSettings.providers,
      models: ccAliasSettings.models,
    });
    finalModels = appendCcDiscoveryAliases(
      finalModels,
      (entry) => !Reflect.get(entry, ANTIGRAVITY_EFFORT_FAMILY) && allowAlias(entry)
    );
  }

  // Advertise `<gateway-alias>/<id>` functional-gateway mirrors so discovery
  // clients surface the route that actually has a credential, even when the
  // canonical owner provider has none (e.g. `deepseek/deepseek-v4-flash` fails
  // 404 but `agentrouter/deepseek/deepseek-v4-flash` returns 200). Gated 3
  // levels deep (global > provider > model, see db/functionalGatewayMirrors.ts)
  // and default-off. Only emits a mirror when the canonical owner has no
  // eligible connection for the model AND a passthrough gateway with an active
  // credential covers it.
  const fgGlobal = isFunctionalGatewayGlobalEnabled();
  const fgSettings = getFunctionalGatewaySettingsBulk();
  if (fgGlobal || fgSettings.providers.size > 0 || fgSettings.models.size > 0) {
    const gatewayProviderIds = [...getPassthroughProviders()];
    finalModels = appendFunctionalGatewayMirrors(finalModels, {
      gatewayProviderIds,
      isGateway: (provider) => getPassthroughProviders().has(provider),
      gatewayAlias: (provider) => REGISTRY[provider]?.alias || provider,
      gatewayCovers: (provider, modelId) =>
        hasEligibleConnectionForModel(
          ctx.connections.filter((c) => c.provider === provider),
          modelId
        ),
      gatewayHasConnection: (provider) => ctx.connections.some((c) => c.provider === provider),
      canonicalOwnerHasConnection: (owner) =>
        hasEligibleConnectionForModel(
          ctx.connections.filter((c) => c.provider === owner),
          owner
        ),
    });
    finalModels = finalModels.filter((m) =>
      buildFunctionalGatewayPredicate({ global: fgGlobal, ...fgSettings })(m)
    );
  }

  await yieldTurn();

  // #7694: advertise `<provider>/<model>-<tier>` variants for synced models that
  // captured `reasoning.supported_efforts` at sync time (capabilities.effort_tiers).
  // Derived from the already key-filtered list; skips codex/kimi (own suffix mechanism)
  // and Antigravity effort families (already emit their exact wire tier rows above).
  // Compact mode omits synthetic compatibility aliases.
  if (!compact) {
    const nonAgyFamily = finalModels.filter((entry) => !Reflect.get(entry, ANTIGRAVITY_EFFORT_FAMILY));
    const derived = appendSyncedEffortVariants(nonAgyFamily);
    if (derived.length > nonAgyFamily.length) {
      finalModels = [...finalModels, ...derived.slice(nonAgyFamily.length)];
    }
  }

  await yieldTurn();

  // #4424 follow-up — drop exact-duplicate ids that slip through the per-source push
  // guards (e.g. `codex/gpt-5.5`, `veo-free/seedance` listed twice). Keyed by listing
  // identity (id, type, subtype) so the intentional same-id audio transcription/speech
  // pair survives. Independent of MODELS_CATALOG_PREFIX_MODE; runs as the final guard.
  finalModels = dedupeExactCatalogIds(finalModels, (row) =>
    Boolean(
      REGISTRY[row.owned_by]?.models?.some((model) => model.id === row.root && model.toolCalling === true)
    )
  );

  return finalModels;
}

/**
 * Functional-gateway mirrors remain gateway-prefixed through request-time policy
 * enforcement, so they must authorize that final public ID. Other synthetic IDs
 * are normalized back to their base model before policy enforcement and keep the
 * base model's permission by design.
 */
export async function filterUnauthorizedFunctionalGatewayMirrors(
  models: Array<Record<string, unknown>>,
  apiKey: string,
  isModelAllowed: (key: string, modelId: string) => Promise<boolean>
): Promise<Array<Record<string, unknown>>> {
  const filtered: Array<Record<string, unknown>> = [];
  for (const model of models) {
    if (!isFunctionalGatewayMirror(model)) {
      filtered.push(model);
      continue;
    }

    if (typeof model.id === "string" && (await isModelAllowed(apiKey, model.id))) {
      filtered.push(model);
    }
  }
  return filtered;
}

/**
 * Enrich the selected models and serialise the catalog response.
 *
 * Shared by the full build and by the quota-exclusive short-circuit so both emit a
 * byte-identical envelope. `getContextFallback` supplies the registry default
 * context length for non-combo entries; the quota path passes a no-op because its
 * entries are all `owned_by: "combo"`, which skips enrichment entirely.
 */
export async function finalizeCatalogResponse(
  request: Request,
  finalModels: Array<Record<string, unknown>>,
  getContextFallback: (model: Record<string, unknown>) => number | undefined,
  headers: Record<string, string>,
  enrichmentSnapshot?: CatalogEnrichmentSnapshot
): Promise<Response> {
  const apiKey = extractApiKey(request);
  if (apiKey) {
    const { getApiKeyMetadata, isModelAllowedForKey } = await import("@/lib/db/apiKeys");
    const keyMeta = await getApiKeyMetadata(apiKey);
    if (keyMeta && keyMeta.id !== "env-key" && !keyMeta.allowedQuotas?.length) {
      finalModels = await filterUnauthorizedFunctionalGatewayMirrors(
        finalModels,
        apiKey,
        isModelAllowedForKey
      );
    }
  }

  const includeModelNames = isModelCatalogNamesEnabled();
  // #9147: enrichment is the most expensive single stage of the catalog build —
  // per-entry provider/model resolution plus pricing + token/context override
  // lookups. Two fixes so a large catalog cannot pin the Node.js thread here:
  //  (1) bulk-load the synced-capability + override tables ONCE into an in-memory
  //      snapshot (#9199 machinery) so per-entry enrichment never hits SQLite;
  //  (2) yield to the event loop every `YIELD_EVERY` entries so even the remaining
  //      per-entry work is interleaved with other callers / the dashboard WS.
  const yieldTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  await yieldTurn();
  const capabilityResolutionSnapshot =
    enrichmentSnapshot?.capabilityResolutionSnapshot ?? createModelCapabilityResolutionSnapshot();
  const enriched: Array<Record<string, unknown>> = [];
  const catYIELD_EVERY = 5;
  let catEnrichCount = 0;
  for (const model of finalModels) {
    let listedModel: Record<string, unknown>;
    if (model.owned_by === "combo") {
      const comboName = normalizeCatalogDisplayName(
        typeof model.name === "string" ? model.name : null,
        {
          modelId: typeof model.id === "string" ? model.id : "",
          isCombo: true,
        }
      );
      listedModel = maybeOmitCatalogModelName({ ...model, name: comboName }, includeModelNames);
    } else if (Reflect.get(model, ANTIGRAVITY_EFFORT_FAMILY)) {
      const members = Reflect.get(model, ANTIGRAVITY_EFFORT_MEMBERS);
      const enrichedMembers = Array.isArray(members)
        ? members.map((member) => {
            const entry = enrichCatalogModelEntry(member as Record<string, unknown>, undefined, {
              ...enrichmentSnapshot,
              capabilityResolutionSnapshot,
            });
            const fallbackContextLength = getContextFallback(entry);
            return fallbackContextLength
              ? { ...entry, context_length: fallbackContextLength }
              : entry;
          })
        : [];
      listedModel = maybeOmitCatalogModelName(
        projectAntigravityFamilyMetadata(model, enrichedMembers),
        includeModelNames
      );
    } else {
      const entry = enrichCatalogModelEntry(model, undefined, {
        ...enrichmentSnapshot,
        capabilityResolutionSnapshot,
      });
      const fallbackContextLength = getContextFallback(entry);
      listedModel = fallbackContextLength
        ? { ...entry, context_length: fallbackContextLength }
        : entry;
      listedModel = maybeOmitCatalogModelName(listedModel, includeModelNames);
    }
    // Every non-chat source in catalog.ts sets `type` itself (audio, embedding, image, rerank,
    // moderation, video, music), so a listed model without one is an LLM chat model.
    if (typeof listedModel.type !== "string" || listedModel.type.length === 0) {
      listedModel = { ...listedModel, type: "chat" };
    }
    if(typeof listedModel.id === 'string' && listedModel.id.startsWith('augment-api/')) {
      listedModel={...listedModel,supported_parameters:['tools'],unsupported_parameters:['max_tokens','max_completion_tokens','max_output_tokens','temperature','top_p','stop','tool_choice','response_format'],capabilities:{tools:true,streaming:true,vision:false,output_token_limit:false,sampling:false},output_token_limit_supported:false};
      delete listedModel.max_output_tokens;delete listedModel.max_tokens;delete listedModel.max_input_tokens;delete listedModel.context_length;
    }
    enriched.push(listedModel);
    catEnrichCount++;
    if (catEnrichCount % catYIELD_EVERY === 0) {
      await yieldTurn();
    }
  }
  await yieldTurn();
  const enrichedModels = disambiguateCatalogModelNames(enriched);
  await yieldTurn();
  const orderedModels = sortCatalogModelsProviderGrouped(enrichedModels);
  await yieldTurn();
  // Codex CLI compatibility: its model-catalog refresh (codex_models_manager) does
  // GET /v1/models?client_version=<v> and decodes a JSON object with a TOP-LEVEL
  // `models` array, so the OpenAI-standard `{object,data}` shape makes it fail with
  // "missing field `models`" and log "failed to refresh available models" on every
  // startup. For codex clients only (detected by the codex originator/user-agent) we add
  // an EMPTY `models: []` so the decode succeeds and the error disappears. Every other
  // OpenAI consumer keeps the byte-identical `{object,data}` response.
  //
  // We deliberately keep it EMPTY rather than mirroring the catalog: codex replaces its
  // built-in per-model agent prompt (`base_instructions`, ~21k chars) with whatever a
  // populated entry carries for the selected model, so emitting our models with an
  // empty/foreign `base_instructions` would drop codex's agent prompt to nothing and
  // break its agent behavior (verified empirically against codex 0.137). An empty array
  // keeps codex on its built-in model info — same inference as today, minus the error.
  const responseBody: Record<string, unknown> = {
    object: "list",
    data: orderedModels,
  };
  if (!isCompactEffortCatalog(request) && isCodexModelCatalogClient(request)) {
    responseBody.models = [];
  }

  return Response.json(responseBody, { headers });
}
