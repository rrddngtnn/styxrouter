import type { SqliteAdapter } from "./adapters/types";

/** Use the caller's transaction: a failed audit write must abort the mutation. */
export function auditAdminChange(
  db: SqliteAdapter, action: string, target: string, details?: Record<string, unknown>,
  timestamp = new Date().toISOString(),
) {
  const json = details ? JSON.stringify(details) : null;
  db.prepare(`INSERT INTO audit_log (timestamp, action, actor, target, details, resource_type, status, metadata)
    VALUES (?, ?, 'admin', ?, ?, 'admin_api', 'success', ?)`)
    .run(timestamp, action, target, json, json);
}
