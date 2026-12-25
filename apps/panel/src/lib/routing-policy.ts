type Settings = Record<string, unknown>;

const record = (value: unknown): Settings =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Settings) : {};

export function policySnapshot(source: Settings) {
  const watchdog = record(record(record(source.resilienceSettings).streamRecovery).throughputWatchdog);
  const aliases = Array.isArray(source.wildcardAliases) ? (source.wildcardAliases as { pattern: string; target: string }[]) : [];
  return {
    fallbackStrategy: String(record(source.accountRouting).strategy ?? source.fallbackStrategy ?? "fill-first"),
    comboStrategy: String(source.comboStrategy ?? "fallback"),
    requestRetry: Number(source.requestRetry ?? 2),
    maxRetryIntervalSec: Number(source.maxRetryIntervalSec ?? 30),
    stickyLimit: Number(source.stickyRoundRobinLimit ?? 0),
    softQuotaFloorPercent: Number(source.softQuotaFloorPercent ?? 0),
    accountMinSpacingMs: Number(source.accountMinSpacingMs ?? 0),
    disableStickiness: Boolean(source.disableSessionStickiness),
    promptCacheAffinity: source.promptCacheAffinityEnabled !== false,
    lkgpEnabled: Boolean(source.lkgpEnabled),
    autoRefreshQuota: source.autoRefreshProviderQuota !== false,
    hideHealthLogs: Boolean(source.hideHealthCheckLogs),
    debugMode: Boolean(source.debugMode),
    watchdogEnabled: Boolean(watchdog.enabled),
    aliasesText: aliases.map((a) => `${a.pattern} = ${a.target}`).join("\n"),
  };
}

export type RoutingPolicy = ReturnType<typeof policySnapshot>;

/**
 * Three-way merge of a draft edited from `base` with newer saved values: untouched fields follow
 * `latest`, edited ones stay. `edits` will overwrite a saved value, `conflicts` are the edits that
 * were also changed elsewhere, and `adopted` are untouched fields that changed elsewhere.
 */
export function mergePolicy(base: RoutingPolicy, draft: RoutingPolicy, latest: RoutingPolicy) {
  const keys = Object.keys(latest) as (keyof RoutingPolicy)[];
  const merged = Object.fromEntries(keys.map((key) => [key, draft[key] === base[key] ? latest[key] : draft[key]])) as RoutingPolicy;
  const edits = keys.filter((key) => merged[key] !== latest[key]);
  const conflicts = edits.filter((key) => latest[key] !== base[key]);
  const adopted = keys.filter((key) => draft[key] === base[key] && latest[key] !== base[key]);
  return { merged, edits, conflicts, adopted, needsReview: edits.length > 0 && conflicts.length + adopted.length > 0 };
}

/** Mirrors the server: "fast" is an alias of "priority", and an enabled override without a known tier means Fast. */
export function codexSpeed(stored: unknown): "default" | "priority" | "flex" {
  const { enabled, tier } = record(stored);
  const value = typeof tier === "string" ? tier.trim().toLowerCase() : "";
  if (value === "default" || value === "flex") return value;
  return enabled || value === "priority" || value === "fast" ? "priority" : "default";
}
