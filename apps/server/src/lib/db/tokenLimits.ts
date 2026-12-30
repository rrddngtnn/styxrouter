import { getDbInstance } from "./core";
import type { SqliteAdapter } from "./adapters/types.ts";
import * as queries from "./tokenLimitQueries.ts";

export type * from "./tokenLimitQueries.ts";
export { resetWindowIfElapsed } from "./tokenLimitQueries.ts";

// Migration 073 owns the tables. Preserve the host's legacy schema fallback
// for partial installations; never run DDL from a worker.
const checked = new WeakSet<SqliteAdapter>();
function ensureSchema(db: SqliteAdapter) {
  if (checked.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_key_token_limits (
      id              TEXT PRIMARY KEY,
      api_key_id      TEXT NOT NULL,
      scope_type      TEXT NOT NULL CHECK (scope_type IN ('model', 'provider', 'global')),
      scope_value     TEXT NOT NULL DEFAULT '',
      token_limit     INTEGER NOT NULL CHECK (token_limit > 0),
      reset_interval  TEXT NOT NULL DEFAULT 'monthly' CHECK (reset_interval IN ('daily', 'weekly', 'monthly')),
      reset_time      TEXT,
      enabled         INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (api_key_id, scope_type, scope_value)
    );
    CREATE INDEX IF NOT EXISTS idx_aktl_api_key_id ON api_key_token_limits (api_key_id);
    CREATE TABLE IF NOT EXISTS api_key_token_counters (
      limit_id      TEXT NOT NULL,
      window_start  TEXT NOT NULL,
      tokens_used   INTEGER NOT NULL DEFAULT 0,
      updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (limit_id, window_start),
      FOREIGN KEY (limit_id) REFERENCES api_key_token_limits (id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS api_key_token_limit_reset_logs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      limit_id      TEXT NOT NULL,
      reset_at      TEXT NOT NULL DEFAULT (datetime('now')),
      prev_tokens   INTEGER NOT NULL DEFAULT 0,
      window_start  TEXT NOT NULL,
      FOREIGN KEY (limit_id) REFERENCES api_key_token_limits (id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_aktlrl_limit_id ON api_key_token_limit_reset_logs (limit_id);
  `);
  if (!db.inTransaction) checked.add(db);
}

function tokenQuery<Args extends unknown[], Result>(query: (db: SqliteAdapter, ...args: Args) => Result) {
  return (...args: Args): Result => {
    const db = getDbInstance();
    ensureSchema(db);
    return query(db, ...args);
  };
}

export const upsertTokenLimit = tokenQuery(queries.upsertTokenLimit);
export const listTokenLimits = tokenQuery(queries.listTokenLimits);
export const getTokenLimitsForRequest = tokenQuery(queries.getTokenLimitsForRequest);
export const deleteTokenLimit = tokenQuery(queries.deleteTokenLimit);
export const getWindowUsage = tokenQuery(queries.getWindowUsage);
export const incrementWindowTokens = tokenQuery(queries.incrementWindowTokens);
export const logTokenLimitReset = tokenQuery(queries.logTokenLimitReset);
