import { getCreditsMode } from "../open-sse/services/antigravityCredits.ts";
import { hydrateCodexQuotaCacheForRequest, isQuotaExhaustedForRequest } from "../src/domain/quotaCache.ts";
import { toProviderConnection } from "../src/lib/db/providers/lazyConnectionView.ts";
import { evaluateQuotaLimitPolicy, prepareAccountChecks } from "../src/sse/services/auth.ts";
import { getSettings } from "../src/lib/db/settings.ts";
import { isProviderBlockedByIdOrAlias } from "../src/shared/utils/noAuthProviders.ts";

// Evaluate one selection, not every model in the provider-wide inventory. Literal
// catalog membership is separate from routing (e.g. effort aliases, fail-open providers).
export async function accountModelObservation(account: unknown, catalog: { id: string }[] | undefined, model: string | null) {
  const c = toProviderConnection(account);
  const ids = new Set(Array.isArray(catalog) ? catalog.map(row => row.id) : []);
  const stamp = c.providerSpecificData.modelCatalogSyncedAt;
  const syncedAt = typeof stamp === "string" && Number.isFinite(Date.parse(stamp))
    ? new Date(stamp).toISOString() : null;
  const advertised = model && ids.size ? ids.has(model) : null;
  async function reason() {
    if (!c.isActive) return "disabled";
    const settings = await getSettings();
    if (isProviderBlockedByIdOrAlias(c.provider, settings.blockedProviders)) return "disabled";
    // A non-empty synced catalog is the only local evidence that this account
    // advertised a model. Missing/empty catalogs intentionally remain unknown.
    if (model && ids.size > 0 && !ids.has(model)) return "notAdvertised";
    const expires = c.tokenExpiresAt ?? c.expiresAt;
    if (expires && Date.parse(expires) <= Date.now() &&
        (c.providerSpecificData.importedToken || c.providerSpecificData.nonRefreshable)) return "expired";
    const checks = await prepareAccountChecks(c.provider, model, [c]);
    switch (checks.status(c)) {
      case "modelExcluded": return "excluded";
      case "modelNotAdvertised": return "notAdvertised";
      case "rateLimited": case "codexScopeLimited": case "modelLocked": return "cooldown";
      case "terminalStatus": {
        const status = c.testStatus?.trim().toLowerCase();
        return status === "expired" ? "expired" : status === "credits_exhausted" ? "quota" : "unavailable";
      }
    }
    if (!model) return null;
    hydrateCodexQuotaCacheForRequest(c, model);
    const bypass = c.provider === "antigravity" && getCreditsMode() === "always";
    if ((!bypass && evaluateQuotaLimitPolicy(c.provider, c, model).blocked) ||
        isQuotaExhaustedForRequest(c.id, c.provider, model)) return "quota";
    return null;
  }
  return { syncedAt, advertisedCount: ids.size || null, advertised, reason: await reason() };
}
