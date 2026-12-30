/**
 * Token Limit Counter — in-memory write-through accelerator.
 *
 * The DB (api_key_token_counters) is the source of truth for enforcement.
 * This module keeps a short-lived in-memory mirror of the current window's
 * usage per limit to avoid a DB round-trip on every hot-path read, and seeds
 * a cold window by SUMming usage_history for the active window when no counter
 * row exists yet.
 *
 * Steps 006/007 (checkTokenLimits / recordTokenUsage) build on top of this.
 *
 * @module services/tokenLimitCounter
 */

import { getDbInstance } from "../../src/lib/db/core.ts";
import {
  resetWindowIfElapsed,
  getWindowUsage,
  incrementWindowTokens,
  getTokenLimitsForRequest,
  type TokenLimit,
} from "../../src/lib/db/tokenLimits.ts";
import { applyTokenDelta, historicalTokens } from "../../src/lib/db/tokenLimitQueries.ts";
import { registerDbStateResetter } from "../../src/lib/db/stateReset.ts";

interface CacheEntry {
  windowStart: string;
  tokensUsed: number;
  /** epoch-ms when this cache entry was last synced from / written to the DB */
  syncedAt: number;
}

/** key = `${limitId}` ; value tracks the *current* window only */
const cache = new Map<string, CacheEntry>();

/** Cache entries older than this are re-validated against the DB on read. */
const CACHE_TTL_MS = 5_000;

/**
 * Sum billable tokens recorded in usage_history for this limit's API key within
 * the active window, filtered by scope (model / provider / global). Used to seed
 * a cold counter so enforcement is correct even before the first write-through.
 *
 * Returns the windowed total (>= 0). DB-authoritative point-in-time read.
 */
export function seedWindowUsageFromHistory(limit: TokenLimit, now = Date.now()): number {
  return historicalTokens(getDbInstance(), limit, now);
}

/**
 * Current-window usage for a limit. DB is authoritative; the in-memory cache is
 * a read accelerator only. On a fresh window with no DB counter row, seeds the
 * value from usage_history so enforcement is correct immediately.
 *
 * `forceFresh` bypasses the cache (used by the authoritative enforcement read).
 */
export function getCurrentWindowUsage(
  limit: TokenLimit,
  now = Date.now(),
  forceFresh = false
): number {
  const { windowStart } = resetWindowIfElapsed(limit, now);
  const cached = cache.get(limit.id);

  if (
    !forceFresh &&
    cached &&
    cached.windowStart === windowStart &&
    now - cached.syncedAt < CACHE_TTL_MS
  ) {
    return cached.tokensUsed;
  }

  // DB point-read (authoritative for the window).
  let dbUsage = getWindowUsage(limit, now);

  // Cold window: no counter row yet → seed from usage_history and PERSIST the
  // seed to the counter row so a subsequent recordTokenUsage increment does not
  // forget the existing historical usage in this window (force-fresh read then
  // first record must accumulate on top of history, not restart from 0).
  if (dbUsage === 0 && (forceFresh || !cached || cached.windowStart !== windowStart)) {
    const seeded = seedWindowUsageFromHistory(limit, now);
    if (seeded > 0) {
      // A worker may have initialized the same window after our first read.
      // Recheck under the write lock before seeding; never add a stale seed.
      const db = getDbInstance();
      dbUsage = db.immediate(() => getWindowUsage(limit, now) ||
        incrementWindowTokens(limit.id, windowStart, seedWindowUsageFromHistory(limit, now)));
    }
  }

  cache.set(limit.id, { windowStart, tokensUsed: dbUsage, syncedAt: now });
  return dbUsage;
}

/**
 * Atomically add `tokens` to the DB counter for the limit's current window and
 * update the in-memory cache to the new authoritative total. Returns the total.
 *
 * NOTE: callers that need transactional reset-detection (step 007) should call
 * the DB increment inside their own transaction; this helper is the simple
 * write-through used outside a transaction.
 */
export function addWindowTokens(limit: TokenLimit, tokens: number, now = Date.now()): number {
  const { windowStart } = resetWindowIfElapsed(limit, now);
  const delta = tokens > 0 ? Math.floor(tokens) : 0;
  const newTotal = incrementWindowTokens(limit.id, windowStart, delta);
  cache.set(limit.id, { windowStart, tokensUsed: newTotal, syncedAt: now });
  return newTotal;
}

/** Overwrite the cache entry for a limit (e.g. after a transactional increment in step 007). */
export function syncCache(limitId: string, windowStart: string, tokensUsed: number): void {
  cache.set(limitId, { windowStart, tokensUsed, syncedAt: Date.now() });
}

/** Drop a single limit's cache entry (e.g. on limit delete/update). */
export function invalidateLimit(limitId: string): void {
  cache.delete(limitId);
}

/** Clear the whole cache (tests / config reload). */
export function clearTokenLimitCache(): void {
  cache.clear();
}
registerDbStateResetter(clearTokenLimitCache);

/**
 * Breach detail returned when an applicable token limit is exceeded. `remaining`
 * is `limitValue - tokensUsed` (clamped at 0). The breach with the SMALLEST
 * remaining is the most-restrictive and is the one returned by checkTokenLimits.
 */
export interface TokenLimitBreach {
  limitId: string;
  scopeType: TokenLimit["scopeType"];
  scopeValue: string;
  limitValue: number;
  tokensUsed: number;
  remaining: number;
  windowStart: string;
  nextResetAt: number;
}

/**
 * Enforcement check. Loads every enabled limit applicable to (apiKeyId, provider,
 * model) — model-scoped, provider-scoped, and global — reads DB-authoritative
 * window usage for each (forceFresh, bypassing the read cache), and returns the
 * most-restrictive breach (smallest remaining tokens) or null if none breach.
 *
 * A limit is breached when window usage is at or above the configured limit
 * (tokensUsed >= limitValue), i.e. there is no remaining budget for more tokens.
 *
 * @param apiKeyId  the API key id (required)
 * @param provider  resolved upstream provider id (optional; "" matches no provider scope)
 * @param model     resolved model id (optional; "" matches no model scope)
 */
export function checkTokenLimits(
  apiKeyId: string,
  provider = "",
  model = "",
  now = Date.now()
): TokenLimitBreach | null {
  if (!apiKeyId) return null;

  const limits = getTokenLimitsForRequest(apiKeyId, provider, model);
  if (!limits || limits.length === 0) return null;

  let worst: TokenLimitBreach | null = null;

  for (const limit of limits) {
    if (limit.enabled === false) continue;
    const limitValue = limit.tokenLimit;
    if (!Number.isFinite(limitValue) || limitValue <= 0) continue;

    // Authoritative read (bypass the in-memory accelerator).
    const tokensUsed = getCurrentWindowUsage(limit, now, true);
    if (tokensUsed < limitValue) continue; // within budget

    const { windowStart, nextResetAt } = resetWindowIfElapsed(limit, now);
    const remaining = Math.max(0, limitValue - tokensUsed);
    const breach: TokenLimitBreach = {
      limitId: limit.id,
      scopeType: limit.scopeType,
      scopeValue: limit.scopeValue,
      limitValue,
      tokensUsed,
      remaining,
      windowStart,
      nextResetAt,
    };

    // Most-restrictive wins: smallest remaining. Tie-break: smaller limitValue.
    if (
      worst === null ||
      breach.remaining < worst.remaining ||
      (breach.remaining === worst.remaining && breach.limitValue < worst.limitValue)
    ) {
      worst = breach;
    }
  }

  return worst;
}

/**
 * Record token consumption against every applicable token limit for a request.
 *
 * Standalone compatibility helper. The DB work runs in a transaction so the
 * reset-detection + reset-log + atomic increment for all matching limits commit
 * atomically. The in-memory cache is updated to the new authoritative totals.
 *
 * A rollover (window reset) is detected when the current window has no counter
 * row yet but a prior window row for the same limit still holds usage; in that
 * case a reset-log row is written before incrementing the new window.
 *
 * @param apiKeyId  API key id (no-op if falsy)
 * @param provider  resolved upstream provider id
 * @param model     resolved model id
 * @param tokens    billable tokens consumed by this request (no-op if <= 0)
 */
export function recordTokenUsage(
  apiKeyId: string,
  provider: string,
  model: string,
  tokens: number
): void {
  if (!apiKeyId) return;
  const delta = Number.isFinite(tokens) && tokens > 0 ? Math.floor(tokens) : 0;
  if (delta <= 0) return;

  // Compatibility for callers with no usage receipt. Chat writes both in one
  // transaction instead of scheduling a second, independent increment.
  void Promise.resolve().then(() => {
    const db = getDbInstance();
    const applied = db.immediate(() => applyTokenDelta(db, apiKeyId, provider, model, delta, Date.now()));
    for (const a of applied) syncCache(a.limitId, a.windowStart, a.total);
  }).catch(() => {});
}
