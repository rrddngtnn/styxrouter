/**
 * Per-API-Key Token Limits — Persistence Layer
 *
 * Enforcement-grade token budgets attachable to an API key, scoped to a
 * specific model, a specific provider, or globally. Complements the USD cost
 * budgets in domainState.ts / src/domain/costRules.ts.
 *
 * Tables (migration 073): api_key_token_limits, api_key_token_counters,
 *                         api_key_token_limit_reset_logs.
 *
 * @module lib/db/tokenLimits
 */

import { randomUUID } from "crypto";
import type { SqliteAdapter } from "./adapters/types.ts";
import { getBudgetWindow, type BudgetResetInterval } from "../../domain/budgetWindow.ts";

export type TokenLimitScopeType = "model" | "provider" | "global";

export interface TokenLimit {
  id: string;
  apiKeyId: string;
  scopeType: TokenLimitScopeType;
  scopeValue: string;
  tokenLimit: number;
  resetInterval: BudgetResetInterval;
  resetTime: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertTokenLimitInput {
  id?: string;
  apiKeyId: string;
  scopeType: TokenLimitScopeType;
  scopeValue?: string;
  tokenLimit: number;
  resetInterval?: BudgetResetInterval;
  resetTime?: string;
  enabled?: boolean;
}

export interface TokenWindowState {
  windowStart: string;
  didReset: boolean;
  periodStartAt: number;
  nextResetAt: number;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function normalizeScopeType(value: unknown): TokenLimitScopeType {
  if (value === "model" || value === "provider" || value === "global") return value;
  return "global";
}

function normalizeResetInterval(value: unknown): BudgetResetInterval {
  if (value === "daily" || value === "weekly" || value === "monthly") return value;
  return "monthly";
}

function rowToTokenLimit(row: unknown): TokenLimit {
  const r = asRecord(row);
  return {
    id: typeof r.id === "string" ? r.id : "",
    apiKeyId: typeof r.api_key_id === "string" ? r.api_key_id : "",
    scopeType: normalizeScopeType(r.scope_type),
    scopeValue: typeof r.scope_value === "string" ? r.scope_value : "",
    tokenLimit: toNumber(r.token_limit),
    resetInterval: normalizeResetInterval(r.reset_interval),
    resetTime: typeof r.reset_time === "string" && r.reset_time ? r.reset_time : "00:00",
    enabled: toNumber(r.enabled, 1) !== 0,
    createdAt: typeof r.created_at === "string" ? r.created_at : "",
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : "",
  };
}

// ──────────────── CRUD ────────────────

/**
 * Insert or update a token limit. Upsert key is (api_key_id, scope_type, scope_value).
 * Returns the persisted row.
 */
export function upsertTokenLimit(db: SqliteAdapter, input: UpsertTokenLimitInput): TokenLimit {
  const scopeType = normalizeScopeType(input.scopeType);
  const scopeValue = scopeType === "global" ? "" : (input.scopeValue ?? "").trim();
  const resetInterval = normalizeResetInterval(input.resetInterval);
  const resetTime =
    typeof input.resetTime === "string" && input.resetTime ? input.resetTime : "00:00";
  const enabled = input.enabled === false ? 0 : 1;
  const tokenLimit = Math.floor(toNumber(input.tokenLimit));
  const id = input.id && input.id.trim() ? input.id.trim() : randomUUID();

  db.prepare(
    `INSERT INTO api_key_token_limits
       (id, api_key_id, scope_type, scope_value, token_limit, reset_interval, reset_time, enabled, created_at, updated_at)
     VALUES (@id, @apiKeyId, @scopeType, @scopeValue, @tokenLimit, @resetInterval, @resetTime, @enabled, datetime('now'), datetime('now'))
     ON CONFLICT(api_key_id, scope_type, scope_value)
     DO UPDATE SET token_limit    = excluded.token_limit,
                   reset_interval = excluded.reset_interval,
                   reset_time     = excluded.reset_time,
                   enabled        = excluded.enabled,
                   updated_at     = datetime('now')`
  ).run({ id, apiKeyId: input.apiKeyId, scopeType, scopeValue, tokenLimit, resetInterval, resetTime, enabled });

  const row = db
    .prepare(
      "SELECT * FROM api_key_token_limits WHERE api_key_id = ? AND scope_type = ? AND scope_value = ?"
    )
    .get(input.apiKeyId, scopeType, scopeValue);
  return rowToTokenLimit(row);
}

/** List all token limits for an API key (ordered most-specific first: model, provider, global). */
export function listTokenLimits(db: SqliteAdapter, apiKeyId: string): TokenLimit[] {
  return db
    .prepare(
      `SELECT * FROM api_key_token_limits
       WHERE api_key_id = ?
       ORDER BY CASE scope_type WHEN 'model' THEN 0 WHEN 'provider' THEN 1 ELSE 2 END, scope_value`
    )
    .all(apiKeyId)
    .map(rowToTokenLimit);
}

/**
 * Return the enabled limits that apply to a given request: the model-scoped row
 * (scope_value === model), the provider-scoped row (scope_value === provider),
 * and the global row. Used by the enforcement read.
 */
export function getTokenLimitsForRequest(
  db: SqliteAdapter,
  apiKeyId: string,
  provider: string,
  model: string
): TokenLimit[] {
  return db
    .prepare(
      `SELECT * FROM api_key_token_limits
       WHERE api_key_id = @apiKeyId
         AND enabled = 1
         AND (
           (scope_type = 'global')
           OR (scope_type = 'model' AND scope_value = @model)
           OR (scope_type = 'provider' AND scope_value = @provider)
         )`
    )
    .all({ apiKeyId, model: model || "", provider: provider || "" } as JsonRecord)
    .map(rowToTokenLimit);
}

/** Delete a token limit by id (counters + reset logs cascade in app code below). */
export function deleteTokenLimit(db: SqliteAdapter, id: string): boolean {
  // FK pragma is OFF in this build; delete dependents explicitly.
  db.prepare("DELETE FROM api_key_token_counters WHERE limit_id = ?").run(id);
  db.prepare("DELETE FROM api_key_token_limit_reset_logs WHERE limit_id = ?").run(id);
  const info = db.prepare("DELETE FROM api_key_token_limits WHERE id = ?").run(id);
  return info.changes > 0;
}

// ──────────────── Counters (concurrency-safe under WAL) ────────────────

/**
 * Pure boundary calculator. Resolves the active window for a limit at `now`
 * and reports whether the window has rolled since the limit's last-known window.
 * No DB writes. Window math reused from costRules.getBudgetWindow.
 */
export function resetWindowIfElapsed(limit: TokenLimit, now = Date.now()): TokenWindowState {
  const window = getBudgetWindow(limit.resetInterval, limit.resetTime, now);
  const windowStart = String(window.periodStartAt);
  return {
    windowStart,
    didReset: false, // caller compares against the stored counter row to decide rollover
    periodStartAt: window.periodStartAt,
    nextResetAt: window.nextResetAt,
  };
}

/**
 * Read-only point-read of the current window's usage for a limit.
 * Returns 0 if no counter row exists yet (cold window). DB-authoritative.
 */
export function getWindowUsage(db: SqliteAdapter, limit: TokenLimit, now = Date.now()): number {
  const { windowStart } = resetWindowIfElapsed(limit, now);
  const row = db
    .prepare(
      "SELECT tokens_used FROM api_key_token_counters WHERE limit_id = ? AND window_start = ?"
    )
    .get(limit.id, windowStart);
  return toNumber(asRecord(row).tokens_used);
}

/**
 * Atomically add `tokens` to the counter for (limitId, windowStart) and return
 * the new running total. Uses UPSERT (no read-then-write) so concurrent
 * increments under WAL cannot lose updates.
 */
export function incrementWindowTokens(
  db: SqliteAdapter,
  limitId: string,
  windowStart: string,
  tokens: number
): number {
  const delta = Math.max(0, Math.floor(toNumber(tokens)));
  const row = db
    .prepare(
      `INSERT INTO api_key_token_counters (limit_id, window_start, tokens_used, updated_at)
       VALUES (@limitId, @windowStart, @tokens, datetime('now'))
       ON CONFLICT(limit_id, window_start)
       DO UPDATE SET tokens_used = tokens_used + excluded.tokens_used,
                     updated_at  = datetime('now')
       RETURNING tokens_used`
    )
    .get({ limitId, windowStart, tokens: delta });
  return toNumber(asRecord(row).tokens_used);
}

/** Append a window-reset audit log row. */
export function logTokenLimitReset(
  db: SqliteAdapter,
  limitId: string,
  prevTokens: number,
  windowStart: string
): void {
  db.prepare(
    `INSERT INTO api_key_token_limit_reset_logs (limit_id, reset_at, prev_tokens, window_start)
     VALUES (?, datetime('now'), ?, ?)`
  ).run(limitId, Math.max(0, Math.floor(toNumber(prevTokens))), windowStart);
}

export function historicalTokens(db: SqliteAdapter, limit: TokenLimit, now: number): number {
  const { periodStartAt } = resetWindowIfElapsed(limit, now);
  const params = [limit.apiKeyId, new Date(periodStartAt).toISOString()];
  const scope = limit.scopeType === "model" ? " AND model = ?"
    : limit.scopeType === "provider" ? " AND provider = ?" : "";
  if (scope) params.push(limit.scopeValue);
  // Cache tokens are a breakdown of input, not an additional charge.
  const row = db.prepare(`SELECT COALESCE(SUM(COALESCE(tokens_input, 0) +
    COALESCE(tokens_output, 0) + COALESCE(tokens_reasoning, 0)), 0) AS total
    FROM usage_history WHERE api_key_id = ? AND timestamp >= ?${scope}`).get(...params);
  return Math.max(0, Math.floor(toNumber(asRecord(row).total)));
}

/** Caller holds the writer transaction. Seed BEFORE inserting the current usage row. */
export function applyTokenDelta(
  db: SqliteAdapter, apiKeyId: string, provider: string, model: string, tokens: number, now: number
) {
  const delta = Math.floor(toNumber(tokens));
  if (!apiKeyId || delta <= 0) return [];
  return getTokenLimitsForRequest(db, apiKeyId, provider, model).map(limit => {
    const { windowStart } = resetWindowIfElapsed(limit, now);
    const current = db.prepare(`SELECT 1 FROM api_key_token_counters
      WHERE limit_id = ? AND window_start = ?`).get(limit.id, windowStart);
    let seed = 0;
    if (!current) {
      const prior = db.prepare(`SELECT tokens_used FROM api_key_token_counters
        WHERE limit_id = ? AND window_start < ? ORDER BY window_start DESC LIMIT 1`)
        .get(limit.id, windowStart);
      const previous = toNumber(asRecord(prior).tokens_used);
      if (previous > 0) logTokenLimitReset(db, limit.id, previous, windowStart);
      seed = historicalTokens(db, limit, now);
    }
    const total = incrementWindowTokens(db, limit.id, windowStart, seed + delta);
    return { limitId: limit.id, windowStart, total };
  });
}
