import { createHash } from "node:crypto";
import { getDbInstance } from "../core";
import { auditAdminChange } from "../adminAudit";
import { invalidateDbCache } from "../readCache";
import { reorderConnections, StaleAccountOrder } from "./deletion";

type Row = { id: string; priority: number | null; storage: string; fingerprint: string };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function inspect(db: ReturnType<typeof getDbInstance>, provider: string) {
  // Match the panel and reorderConnections, including SQLite's NULL and tie ordering.
  // Sort by the stored column, not the sanitized projection (text/blob would sort as NULL).
  // Keep malformed values out of responses and audit, but bind them to the preview.
  const rows = db.prepare(`SELECT id, typeof(priority) AS storage,
    CASE WHEN typeof(priority) IN ('integer','real') THEN priority END AS priority,
    CASE WHEN typeof(priority) = 'real' THEN printf('%!.26g', priority) ELSE hex(priority) END AS fingerprint
    FROM provider_connections AS pc WHERE provider = ? ORDER BY pc.priority ASC, updated_at DESC, id ASC`).all(provider) as Row[];
  const issues = { nulls: 0, zeros: 0, invalid: 0, duplicates: 0, gaps: 0 };
  const seen = new Set<number>();
  let changes = 0;
  const ranks = rows.map(({ id, priority, storage }, index) => {
    if (storage === 'null') issues.nulls++;
    else if (priority === 0) issues.zeros++;
    else if (storage !== 'integer' || priority === null || !Number.isSafeInteger(priority) || priority < 1) issues.invalid++;
    else if (seen.has(priority)) issues.duplicates++;
    else seen.add(priority);
    if (priority !== index + 1) changes++;
    return { id, priority: storage === 'null' || Number.isFinite(priority) ? priority : 'invalid' };
  });
  for (let i = 1; i <= rows.length; i++) if (!seen.has(i)) issues.gaps++;
  const order = digest([provider, rows.map(row => row.id)]);
  const revision = digest([order, rows.map(row => [row.storage, row.fingerprint])]);
  return { ranks, health: { provider, total: rows.length, healthy: changes === 0, changes, issues, order, revision } };
}

export function accountOrderHealth(provider: string) {
  return inspect(getDbInstance(), provider).health;
}

export function repairAccountOrder(provider: string, expected: { order: string; revision: string }) {
  const db = getDbInstance();
  const result = db.immediate(() => {
    const before = inspect(db, provider);
    if (!before.health.total) return null;
    if (before.health.order !== expected.order) throw new StaleAccountOrder();
    // A lost response or simultaneous identical repair can be retried without another audit.
    if (before.health.healthy) return { changed: false, health: before.health };
    if (before.health.revision !== expected.revision) throw new StaleAccountOrder();
    reorderConnections(db as unknown as Parameters<typeof reorderConnections>[0], provider);
    const after = inspect(db, provider);
    if (!after.health.healthy || after.health.order !== expected.order) throw new Error("Priority repair verification failed");
    auditAdminChange(db, "connection.priority.repair", provider, { before: before.ranks, after: after.ranks });
    return { changed: true, health: after.health };
  });
  if (result?.changed) invalidateDbCache("connections");
  return result;
}
