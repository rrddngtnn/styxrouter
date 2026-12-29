import { getOpenDbInstance } from "../core";
import type { SqliteAdapter } from "../adapters/types";

// TEMP triggers see only this connection's changes. They disappear on close,
// roll back with the write, and never modify another installation's schema.
// PRAGMA data_version covers commits by other connections conservatively.
const tracked = new WeakSet<SqliteAdapter>();
const namespaces = "('pricing','pricing_synced','models_dev_pricing','databaseSettings','settings')";

function trackWrites(db: SqliteAdapter) {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS styx_analytics_revision (
    id INTEGER PRIMARY KEY, usage INTEGER NOT NULL, report INTEGER NOT NULL
  ); INSERT OR IGNORE INTO styx_analytics_revision VALUES (1, 0, 0)`);
  for (const table of ["usage_history", "daily_usage_summary", "key_value", "call_logs", "api_keys", "provider_nodes"]) {
    const column = ["call_logs", "api_keys", "provider_nodes"].includes(table) ? "report" : "usage";
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      let when = "";
      if (table === "key_value") {
        const checks = [];
        if (op !== "INSERT") checks.push(`OLD.namespace IN ${namespaces}`);
        if (op !== "DELETE") checks.push(`NEW.namespace IN ${namespaces}`);
        when = `WHEN ${checks.join(" OR ")}`;
      }
      // All identifiers here come from the fixed lists above.
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS analytics_${table}_${op} AFTER ${op} ON main.${table}
        ${when} BEGIN UPDATE styx_analytics_revision SET ${column} = ${column} + 1 WHERE id = 1; END`);
    }
  }
  tracked.add(db);
}

export function analyticsSnapshot(overview: boolean) {
  const db = getOpenDbInstance();
  if (!db || !db.open || db.driver === "sql.js") return null;
  try {
    const inTransaction = db.inTransaction ?? (db.raw as { isTransaction?: boolean })?.isTransaction;
    if (inTransaction !== false) return null;
    if (!tracked.has(db)) trackWrites(db);
    const row = db.prepare(`SELECT usage, report, data_version AS external
      FROM temp.styx_analytics_revision, pragma_data_version WHERE id = 1`).get() as Record<string, number>;
    if (![row.usage, row.report, row.external].every(Number.isSafeInteger)) return null;
    return { db, revision: `${row.external}:${row.usage}:${overview ? 0 : row.report}` };
  } catch {
    // Missing metrics must never turn an unknown snapshot into a cache hit.
    return null;
  }
}
