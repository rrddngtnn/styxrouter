import { ACCOUNT_FALLBACK_STRATEGY_VALUES, type AccountFallbackStrategyValue } from "../shared/constants/routingStrategies";
import { toNumber } from "../shared/utils/numeric";

type Settings = Record<string, unknown>;
type Account = { priority?: number | null; lastUsedAt?: string | null; consecutiveUseCount?: number | null; backoffLevel?: number };

/** Only these two fields can override account selection. Combo strategy is separate. */
export function accountPolicy(settings: Settings, provider?: string) {
  const overrides = settings.providerStrategies as Record<string, Settings> | undefined;
  const override = provider && overrides && Object.hasOwn(overrides, provider) ? overrides[provider] : undefined;
  return {
    strategy: (override?.fallbackStrategy || settings.fallbackStrategy || "fill-first") as AccountFallbackStrategyValue,
    stickyLimit: toNumber(override?.stickyRoundRobinLimit ?? settings.stickyRoundRobinLimit, 3),
    overridden: Boolean(override?.fallbackStrategy || override?.stickyRoundRobinLimit != null),
  };
}

/** One allowlisted projection for the management UI, including providers without accounts. */
export function accountRoutingView({ settings, revision }: { settings: Settings; revision: number }) {
  const { strategy, stickyLimit } = accountPolicy(settings);
  const overrides = Object.fromEntries(Object.entries(settings.providerStrategies ?? {}).map(([id, entry]) => {
    const { fallbackStrategy, stickyRoundRobinLimit } = entry ?? {};
    return [id, { ...(fallbackStrategy ? { fallbackStrategy } : {}), ...(stickyRoundRobinLimit != null ? { stickyRoundRobinLimit } : {}) }];
  }));
  return { strategy, stickyLimit, overrides, revision, choices: ACCOUNT_FALLBACK_STRATEGY_VALUES };
}

export function byPriority(a: Account, b: Account) {
  const aPriority = Number.isSafeInteger(a.priority) && a.priority! > 0 ? a.priority! : 999;
  const bPriority = Number.isSafeInteger(b.priority) && b.priority! > 0 ? b.priority! : 999;
  return aPriority - bPriority;
}

export function leastRecentlyUsed(a: Account, b: Account) {
  if (!a.lastUsedAt && !b.lastUsedAt) return byPriority(a, b);
  if (!a.lastUsedAt) return -1;
  if (!b.lastUsedAt) return 1;
  return Date.parse(a.lastUsedAt) - Date.parse(b.lastUsedAt);
}

/** Read-only selection shared by the router and simulator. Only dispatch commits the counter. */
function roundRobinChoice<T extends Account>(accounts: T[], limit: number, fallback: boolean) {
  if (!fallback) {
    const current = [...accounts].sort((a, b) =>
      !a.lastUsedAt && !b.lastUsedAt ? byPriority(a, b) : leastRecentlyUsed(b, a)
    )[0];
    const count = current?.consecutiveUseCount || 0;
    if (current?.lastUsedAt && count < limit) return { connection: current, count: count + 1 };
  }
  const connection = [...accounts].sort((a, b) =>
    (a.backoffLevel || 0) - (b.backoffLevel || 0) || leastRecentlyUsed(a, b)
  )[0];
  return { connection, count: 1 };
}

/** A null choice needs a live draw. Usage is committed separately, after selection. */
export function planAccountChoice<T extends Account>(
  accounts: T[], policy: ReturnType<typeof accountPolicy>, compareHealth: (a: T, b: T) => number, fallback = false,
): { connection: T; count?: number } | null {
  if (!accounts.length) return null;
  switch (policy.strategy) {
    case "round-robin": return roundRobinChoice(accounts, policy.stickyLimit, fallback);
    case "least-used": return { connection: [...accounts].sort(leastRecentlyUsed)[0], count: 1 };
    case "cost-optimized": return { connection: [...accounts].sort(byPriority)[0] };
    case "p2c": return accounts.length > 2 ? null : { connection: [...accounts].sort(compareHealth)[0] };
    case "random":
    case "strict-random": return accounts.length > 1 ? null : { connection: accounts[0] };
    default: return { connection: accounts[0] };
  }
}
