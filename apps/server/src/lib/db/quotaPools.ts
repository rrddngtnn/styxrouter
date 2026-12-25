/**
 * db/quotaPools.ts — CRUD for quota_pools and quota_allocations tables.
 *
 * Quota pools group provider connections with per-API-key weight + cap +
 * policy allocations. Used by the Quota Sharing Engine (plan 22, Group B).
 *
 * All SQL goes through prepared statements — never raw string interpolation.
 * Import getDbInstance from ./core (Hard Rule #5).
 */

import { getDbInstance } from "./core";
import { clearApiKeyCaches } from "./apiKeys";
import { parseAllowedQuotas } from "./apiKeys/rowParsers";
import { invalidateModelCatalogCache } from "./readCache";
// Phase B2: auto-mint/prune quotaShared-* combos when pool allocations change.
// Imported lazily (dynamic import in the hook) to avoid circular-dependency
// risk between db/ and quota/ modules. Sync hooks are fire-and-forget; deletion
// awaits its guarded cleanup while metadata is available. Combo failures never
// break pool CRUD.
const quotaComboMaintenance = new Map<string, Promise<unknown>>();
const deletingPools = new Set<string>();

function serializeQuotaComboMaintenance<T>(
  _poolId: string,
  operation: () => Promise<T>
): Promise<T> {
  // Pools sharing a slug mutate the same combo rows. Serialize all CRUD
  // maintenance in-process, including group moves and slug collisions.
  const key = "quota-combos";
  const previous = quotaComboMaintenance.get(key);
  const current = previous ? previous.catch(() => undefined).then(operation) : operation();
  quotaComboMaintenance.set(key, current);
  const cleanup = () => {
    if (quotaComboMaintenance.get(key) === current) quotaComboMaintenance.delete(key);
  };
  void current.then(cleanup, cleanup);
  return current;
}

/** Waits for background combo maintenance queued by earlier pool writes. */
export async function __waitForQuotaComboMaintenanceForTest(): Promise<void> {
  await Promise.all(quotaComboMaintenance.values());
}

async function syncQuotaCombosGuarded(poolId: string): Promise<void> {
  try {
    const { syncQuotaCombos } = await import("@/lib/quota/quotaCombos");
    await syncQuotaCombos(poolId);
  } catch (err) {
    // Guard: combo-sync failure must never break pool CRUD callers.
    console.warn("[quota-pools] syncQuotaCombos failed (non-fatal):", (err as Error)?.message);
  }
}

async function removeQuotaCombosGuarded(poolId: string, snapshot: Awaited<ReturnType<typeof import("@/lib/quota/quotaCombos").resolvePoolForSync>>): Promise<void> {
  try {
    const { removeQuotaCombosForPool } = await import("@/lib/quota/quotaCombos");
    await removeQuotaCombosForPool(poolId, snapshot);
  } catch (err) {
    console.warn(
      "[quota-pools] removeQuotaCombosForPool failed (non-fatal):",
      (err as Error)?.message,
    );
  }
}

// ---------------------------------------------------------------------------
// Local type shapes (aligned with src/lib/quota/dimensions.ts — merged by F7)
// ---------------------------------------------------------------------------

type QuotaUnit = "percent" | "requests" | "tokens" | "usd";
type Policy = "hard" | "soft" | "burst";

export interface PoolAllocation {
  apiKeyId: string;
  weight: number;
  capValue?: number;
  capUnit?: QuotaUnit;
  policy: Policy;
}

export interface QuotaPool {
  id: string;
  exclusive: boolean | null;
  /** Primary / legacy single connection. Kept for back-compat. */
  connectionId: string;
  /** All member connections (≥1 after backfill). Primary is always connectionIds[0]. */
  connectionIds: string[];
  name: string;
  /** Group this pool belongs to. Defaults to 'group-demo' for legacy pools. */
  groupId: string;
  createdAt: string;
  allocations: PoolAllocation[];
}

export interface PoolCreate {
  connectionId: string;
  name: string;
  exclusive?: boolean;
  /** Group to assign this pool to. Defaults to 'group-demo' when omitted. */
  groupId?: string;
  allocations?: PoolAllocation[];
  /**
   * Full member list. When provided, connectionId is ignored for the join table
   * and connectionIds[0] is used as the primary. When omitted, defaults to
   * [connectionId].
   */
  connectionIds?: string[];
}

export interface PoolUpdate {
  name?: string;
  exclusive?: boolean;
  /** When provided, updates the pool's group assignment. */
  groupId?: string;
  allocations?: PoolAllocation[];
  /**
   * When provided, replaces the entire join-table membership for this pool.
   * connection_id column is synced to connectionIds[0].
   */
  connectionIds?: string[];
}

export interface EnsurePoolResult {
  pool: QuotaPool;
  created: boolean;
  updated: boolean;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

interface StatementLike<TRow = unknown> {
  all: (...params: unknown[]) => TRow[];
  get: (...params: unknown[]) => TRow | undefined;
  run: (...params: unknown[]) => { changes: number };
}

interface DbLike {
  prepare: <TRow = unknown>(sql: string) => StatementLike<TRow>;
  transaction: <T>(fn: () => T) => () => T;
}

function getDb(): DbLike {
  return getDbInstance() as unknown as DbLike;
}

// Called only inside the same SQLite write transaction as the pool mutation.
// Read and write the current value under the write lock to avoid lost updates
// when different pools share a key. Invalid metadata must fail the transaction.
function reconcileExclusiveKeys(db: DbLike, poolId: string, previous: string[], next: string[], exclusive: boolean): void {
  const read = db.prepare<{ allowed_quotas: string | null }>("SELECT allowed_quotas FROM api_keys WHERE id = ?");
  const write = db.prepare("UPDATE api_keys SET allowed_quotas = ? WHERE id = ?");
  const nextSet = new Set(next);
  for (const id of new Set([...previous, ...next])) {
    const row = read.get(id);
    if (!row) throw new Error(`Quota allocation references missing API key: ${id}`);
    const quotas = parseAllowedQuotas(row.allowed_quotas);
    const desired = quotas.filter((value: string) => value !== poolId);
    if (exclusive && nextSet.has(id)) {
      const denied = desired.indexOf("__quota_access_revoked__");
      if (denied !== -1) desired.splice(denied, 1);
      desired.push(poolId);
    } else if (quotas.includes(poolId) && desired.length === 0) {
      // Empty means unrestricted, so retain an unresolvable deny marker instead.
      desired.push("__quota_access_revoked__");
    }
    if (JSON.stringify(quotas) !== JSON.stringify(desired)) write.run(JSON.stringify(desired), id);
  }
}

/**
 * Asserts that all connections in the list belong to the same provider.
 * Throws if mixed providers are detected. No-op when list has 0 or 1 entry.
 * Uses a single DISTINCT query against provider_connections (sync — better-sqlite3).
 */
function assertSingleProvider(connectionIds: string[]): void {
  if (!connectionIds || connectionIds.length <= 1) return;
  const db = getDb();
  const placeholders = connectionIds.map(() => "?").join(",");
  const rows = db
    .prepare<{
      provider: string;
    }>(`SELECT DISTINCT provider FROM provider_connections WHERE id IN (${placeholders})`)
    .all(...connectionIds);
  const providers = rows.map((r) => r.provider).filter(Boolean);
  if (new Set(providers).size > 1) {
    throw new Error(
      `A quota pool must use a single provider (got: ${[...new Set(providers)].join(", ")})`,
    );
  }
}

interface PoolRow {
  exclusive: number | null;
  id: string;
  connection_id: string;
  name: string;
  group_id: string | null;
  created_at: string;
}

interface AllocationRow {
  pool_id: string;
  api_key_id: string;
  weight: number;
  cap_value: number | null;
  cap_unit: string | null;
  policy: string;
}

const VALID_POLICIES: ReadonlySet<string> = new Set<Policy>(["hard", "soft", "burst"]);

/**
 * Fail-safe policy normalization at the DB read boundary. A column value outside
 * `hard | soft | burst` (corrupted/legacy row, or a value inserted while the
 * table CHECK constraint was bypassed) is coerced to the most restrictive
 * policy, `hard`, instead of being trusted via a raw `as Policy` cast. This
 * prevents an unknown policy from reaching the fair-share engine, where it would
 * otherwise be a silent fail-OPEN (issue #10).
 */
function normalizePolicy(value: string): Policy {
  return VALID_POLICIES.has(value) ? (value as Policy) : "hard";
}

function rowToAllocation(row: AllocationRow): PoolAllocation {
  const alloc: PoolAllocation = {
    apiKeyId: row.api_key_id,
    weight: row.weight,
    policy: normalizePolicy(row.policy),
  };
  if (row.cap_value != null) alloc.capValue = row.cap_value;
  if (row.cap_unit != null) alloc.capUnit = row.cap_unit as QuotaUnit;
  return alloc;
}

interface PoolConnectionRow {
  connection_id: string;
}

function getConnectionIds(poolId: string, fallbackConnectionId: string): string[] {
  const rows = getDb()
    .prepare<PoolConnectionRow>(
      "SELECT connection_id FROM quota_pool_connections WHERE pool_id = ? ORDER BY created_at ASC",
    )
    .all(poolId);
  if (rows.length > 0) {
    return rows.map((r) => r.connection_id);
  }
  // Defensive fallback: join table empty (shouldn't happen post-backfill).
  return fallbackConnectionId ? [fallbackConnectionId] : [];
}

function rowToPool(row: PoolRow, allocations: PoolAllocation[]): QuotaPool {
  return {
    id: row.id,
    exclusive: row.exclusive == null ? null : Boolean(row.exclusive),
    connectionId: row.connection_id,
    connectionIds: getConnectionIds(row.id, row.connection_id),
    name: row.name,
    groupId: row.group_id || "group-demo",
    createdAt: row.created_at,
    allocations,
  };
}

function batchBuildPools(rows: PoolRow[]): QuotaPool[] {
  if (rows.length === 0) return [];
  const poolIds = rows.map((r) => r.id);
  const ph = poolIds.map(() => "?").join(",");
  const db = getDb();

  // Batch allocations: 1 query for all pools
  const allocRows = db
    .prepare<AllocationRow>(
      `SELECT pool_id, api_key_id, weight, cap_value, cap_unit, policy FROM quota_allocations WHERE pool_id IN (${ph})`,
    )
    .all(...poolIds);
  const allocsByPool = new Map<string, AllocationRow[]>();
  for (const row of allocRows) {
    const list = allocsByPool.get(row.pool_id);
    if (list) {
      list.push(row);
    } else {
      allocsByPool.set(row.pool_id, [row]);
    }
  }

  // Batch connections: 1 query for all pools
  const connRows = db
    .prepare<{ pool_id: string; connection_id: string }>(
      `SELECT pool_id, connection_id FROM quota_pool_connections WHERE pool_id IN (${ph}) ORDER BY created_at ASC`,
    )
    .all(...poolIds);
  const connsByPool = new Map<string, string[]>();
  for (const row of connRows) {
    const list = connsByPool.get(row.pool_id);
    if (list) {
      list.push(row.connection_id);
    } else {
      connsByPool.set(row.pool_id, [row.connection_id]);
    }
  }

  return rows.map((row) => ({
    id: row.id,
    exclusive: row.exclusive == null ? null : Boolean(row.exclusive),
    connectionId: row.connection_id,
    connectionIds: connsByPool.get(row.id) || [row.connection_id],
    name: row.name,
    groupId: row.group_id || "group-demo",
    createdAt: row.created_at,
    allocations: (allocsByPool.get(row.id) || []).map(rowToAllocation),
  }));
}

function getAllocations(poolId: string): PoolAllocation[] {
  const rows = getDb()
    .prepare<AllocationRow>(
      "SELECT pool_id, api_key_id, weight, cap_value, cap_unit, policy FROM quota_allocations WHERE pool_id = ?",
    )
    .all(poolId);
  return rows.map(rowToAllocation);
}

function makeId(): string {
  return crypto.randomUUID();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * List all quota pools that belong to a specific group.
 * Returns an empty array when no pools match the given groupId.
 */
export function getPoolsByGroup(groupId: string, limit?: number, offset?: number): QuotaPool[] {
  let sql =
    "SELECT id, connection_id, name, group_id, created_at, exclusive FROM quota_pools WHERE group_id = ? ORDER BY created_at ASC";
  const params: unknown[] = [groupId];
  if (limit !== undefined && limit > 0) {
    sql += " LIMIT ?";
    params.push(limit);
    if (offset !== undefined) {
      sql += " OFFSET ?";
      params.push(offset);
    }
  }
  const rows = getDb()
    .prepare<PoolRow>(sql)
    .all(...params);
  return batchBuildPools(rows);
}

/**
 * List all quota pools with their allocations.
 */
export function listPools(options?: { limit?: number; offset?: number }): {
  items: QuotaPool[];
  total: number;
} {
  const limit = options?.limit;
  const offset = options?.offset;
  let sql =
    "SELECT id, connection_id, name, group_id, created_at, exclusive FROM quota_pools ORDER BY created_at ASC";
  const params: unknown[] = [];
  if (limit !== undefined && limit > 0) {
    sql += " LIMIT ?";
    params.push(limit);
    if (offset !== undefined) {
      sql += " OFFSET ?";
      params.push(offset);
    }
  }
  const rows = getDb()
    .prepare<PoolRow>(sql)
    .all(...params);
  const totalRow = getDb().prepare("SELECT count(*) as cnt FROM quota_pools").get() as {
    cnt: number;
  };
  return { items: batchBuildPools(rows), total: totalRow.cnt };
}

/**
 * Get a single pool by id, or null if not found.
 */
export function getPool(id: string): QuotaPool | null {
  const row = getDb()
    .prepare<PoolRow>(
      "SELECT id, connection_id, name, group_id, created_at, exclusive FROM quota_pools WHERE id = ?",
    )
    .get(id);
  if (!row) return null;
  return batchBuildPools([row])[0];
}

/**
 * Create a new quota pool, optionally with initial allocations and member connections.
 * When `connectionIds` is provided, its first element becomes the primary connection_id.
 * When omitted, defaults to [connectionId].
 */
export function createPool(input: PoolCreate): QuotaPool {
  const id = makeId();
  const now = new Date().toISOString();

  // Resolve effective member list and primary connection.
  const members: string[] =
    input.connectionIds && input.connectionIds.length > 0
      ? input.connectionIds
      : [input.connectionId];
  const primaryConnectionId = members[0];

  // Guard: a pool must use a single provider.
  if (input.connectionIds && input.connectionIds.length > 1) {
    assertSingleProvider(input.connectionIds);
  }

  const groupId = input.groupId || "group-demo";

  const database = getDb();
  const doCreate = database.transaction(() => {
    database
      .prepare(
        "INSERT INTO quota_pools (id, connection_id, name, group_id, created_at, exclusive) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, primaryConnectionId, input.name, groupId, now, input.exclusive ? 1 : 0);

    const insertConn = database.prepare(
      "INSERT OR IGNORE INTO quota_pool_connections (pool_id, connection_id) VALUES (?, ?)",
    );
    for (const connId of members) {
      insertConn.run(id, connId);
    }

    if (input.allocations && input.allocations.length > 0) {
      const insertAlloc = database.prepare(
        `INSERT INTO quota_allocations (pool_id, api_key_id, weight, cap_value, cap_unit, policy)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const alloc of input.allocations) {
        insertAlloc.run(
          id,
          alloc.apiKeyId,
          alloc.weight,
          alloc.capValue ?? null,
          alloc.capUnit ?? null,
          alloc.policy,
        );
      }
    }
    if (input.exclusive) reconcileExclusiveKeys(database, id, [], (input.allocations ?? []).map(a => a.apiKeyId), true);
  });
  doCreate();
  if (input.exclusive) clearApiKeyCaches();

  const result = rowToPool(
    {
      id,
      connection_id: primaryConnectionId,
      name: input.name,
      group_id: groupId,
      created_at: now,
      exclusive: input.exclusive ? 1 : 0,
    },
    getAllocations(id),
  );

  // Phase B2: fire-and-forget combo sync; failures are logged but never thrown.
  void serializeQuotaComboMaintenance(id, () => syncQuotaCombosGuarded(id));

  invalidateModelCatalogCache();

  return result;
}

function allocationFingerprint(allocations: PoolAllocation[] = []): string {
  return JSON.stringify(
    allocations
      .map((allocation) => ({
        apiKeyId: allocation.apiKeyId,
        weight: allocation.weight,
        capValue: allocation.capValue ?? null,
        capUnit: allocation.capUnit ?? null,
        policy: allocation.policy,
      }))
      .sort((left, right) => left.apiKeyId.localeCompare(right.apiKeyId))
  );
}

/** Idempotent pool management for automation and bounded CLI callers. */
export function ensurePool(input: PoolCreate): EnsurePoolResult {
  const members = input.connectionIds && input.connectionIds.length > 0
    ? input.connectionIds
    : [input.connectionId];
  const groupId = input.groupId || "group-demo";
  const existing = listPools().items.find((pool) => {
    return pool.name === input.name && pool.groupId === groupId;
  });

  if (!existing) return { pool: createPool(input), created: true, updated: false };

  const allocationsChanged =
    input.allocations !== undefined &&
    allocationFingerprint(existing.allocations) !== allocationFingerprint(input.allocations);
  const membersChanged =
    existing.connectionIds.length !== members.length ||
    existing.connectionIds.some((id) => !members.includes(id));
  const exclusivityChanged = input.exclusive !== undefined && existing.exclusive !== input.exclusive;
  if (!allocationsChanged && !membersChanged && !exclusivityChanged) {
    return { pool: existing, created: false, updated: false };
  }

  const update: PoolUpdate = { connectionIds: members };
  if (input.exclusive !== undefined) update.exclusive = input.exclusive;
  if (input.allocations !== undefined) update.allocations = input.allocations;
  if (input.groupId !== undefined) update.groupId = input.groupId;
  const updated = updatePool(existing.id, update);
  if (!updated) throw new Error(`Quota pool disappeared during ensure: ${existing.id}`);
  return { pool: updated, created: false, updated: true };
}

/**
 * Update an existing pool's name, allocations, and/or member connections.
 * Returns updated pool, or null if pool not found.
 * When `connectionIds` is provided, the join table is replaced atomically and
 * connection_id (primary) is synced to connectionIds[0].
 */
export function updatePool(id: string, input: PoolUpdate): QuotaPool | null {
  if (deletingPools.has(id)) return null;

  const database = getDb();
  const existing = database
    .prepare<PoolRow>(
      "SELECT id, connection_id, name, group_id, created_at, exclusive FROM quota_pools WHERE id = ?",
    )
    .get(id);
  if (!existing) return null;

  // Guard: a pool must use a single provider.
  if (input.connectionIds && input.connectionIds.length > 1) {
    assertSingleProvider(input.connectionIds);
  }

  const doUpdate = database.transaction(() => {
    if (input.allocations !== undefined && input.exclusive === undefined) {
      const current = database.prepare<{ exclusive: number | null }>("SELECT exclusive FROM quota_pools WHERE id = ?").get(id);
      if (current?.exclusive == null) throw new Error(`Quota pool exclusivity is unknown: ${id}; explicitly set exclusive before changing allocations`);
    }
    const previousIds = (input.exclusive !== undefined || input.allocations !== undefined)
      ? getAllocations(id).map(a => a.apiKeyId) : [];
    if (input.exclusive !== undefined) {
      database.prepare("UPDATE quota_pools SET exclusive = ? WHERE id = ?").run(input.exclusive ? 1 : 0, id);
      existing.exclusive = input.exclusive ? 1 : 0;
    }
    if (input.name !== undefined) {
      database.prepare("UPDATE quota_pools SET name = ? WHERE id = ?").run(input.name, id);
      existing.name = input.name;
    }

    if (input.groupId !== undefined) {
      database.prepare("UPDATE quota_pools SET group_id = ? WHERE id = ?").run(input.groupId, id);
      existing.group_id = input.groupId;
    }

    if (input.connectionIds !== undefined && input.connectionIds.length > 0) {
      const newPrimary = input.connectionIds[0];
      // Replace join rows.
      database.prepare("DELETE FROM quota_pool_connections WHERE pool_id = ?").run(id);
      const insertConn = database.prepare(
        "INSERT OR IGNORE INTO quota_pool_connections (pool_id, connection_id) VALUES (?, ?)",
      );
      for (const connId of input.connectionIds) {
        insertConn.run(id, connId);
      }
      // Sync primary column.
      database.prepare("UPDATE quota_pools SET connection_id = ? WHERE id = ?").run(newPrimary, id);
      existing.connection_id = newPrimary;
    }

    if (input.allocations !== undefined) {
      // Inline the allocation upsert inside the transaction (avoids nested transaction).
      database.prepare("DELETE FROM quota_allocations WHERE pool_id = ?").run(id);
      const insertAlloc = database.prepare(
        `INSERT INTO quota_allocations (pool_id, api_key_id, weight, cap_value, cap_unit, policy)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const alloc of input.allocations) {
        insertAlloc.run(
          id,
          alloc.apiKeyId,
          alloc.weight,
          alloc.capValue ?? null,
          alloc.capUnit ?? null,
          alloc.policy,
        );
      }
    }
    if (input.exclusive !== undefined || input.allocations !== undefined) {
      const persisted = database.prepare<{ exclusive: number }>("SELECT exclusive FROM quota_pools WHERE id = ?").get(id);
      if (!persisted) throw new Error(`Quota pool not found: ${id}`);
      reconcileExclusiveKeys(database, id, previousIds, getAllocations(id).map(a => a.apiKeyId), Boolean(persisted.exclusive));
    }
  });
  doUpdate();
  if (input.exclusive !== undefined || input.allocations !== undefined) clearApiKeyCaches();

  const result = rowToPool(existing, getAllocations(id));

  // Phase B2: fire-and-forget combo sync; failures are logged but never thrown.
  void serializeQuotaComboMaintenance(id, () => syncQuotaCombosGuarded(id));

  invalidateModelCatalogCache();

  return result;
}

/**
 * Delete a pool by id. CASCADE removes associated allocations.
 * Also removes join rows in quota_pool_connections.
 * Returns true if a row was deleted, false if not found.
 */
export async function deletePool(id: string): Promise<boolean> {
  if (deletingPools.has(id)) return false;
  const exists = getDb().prepare<{ id: string }>("SELECT id FROM quota_pools WHERE id = ?").get(id);
  if (!exists) return false;
  deletingPools.add(id);

  const deletion = serializeQuotaComboMaintenance(id, async () => {
    // Capture metadata without side effects; clean up only after a successful commit.
    const { resolvePoolForSync } = await import("@/lib/quota/quotaCombos");
    const snapshot = await resolvePoolForSync(id);

    const database = getDb();
    const doDelete = database.transaction(() => {
      database.prepare("DELETE FROM quota_pool_connections WHERE pool_id = ?").run(id);
      // Parse and serialize in JS to preserve all legal string values (SQLite's
      // json_each converts lone surrogates through UTF-8 and changes them).
      const policies = database.prepare<{ id: string; allowed_quotas: unknown }>("SELECT id, allowed_quotas FROM api_keys").all();
      const writePolicy = database.prepare("UPDATE api_keys SET allowed_quotas = ? WHERE id = ?");
      for (const policy of policies) {
        const quotas = parseAllowedQuotas(policy.allowed_quotas);
        if (!quotas.includes(id)) continue;
        const remaining = quotas.filter((quota) => quota !== id);
        writePolicy.run(JSON.stringify(remaining.length ? remaining : ["__quota_access_revoked__"]), policy.id);
      }
      return database.prepare("DELETE FROM quota_pools WHERE id = ?").run(id);
    });
    const result = doDelete();
    if (result.changes <= 0) return false;

    // Direct rewrite of key permission metadata happens above; clear API-key
    // caches so any primed permission entries pick up the new allowed_quotas set.
    clearApiKeyCaches();
    invalidateModelCatalogCache();
    await removeQuotaCombosGuarded(id, snapshot);

    return true;
  });
  const clearDeleting = () => deletingPools.delete(id);
  void deletion.then(clearDeleting, clearDeleting);
  return deletion;
}

/**
 * Replace all allocations for a pool with the provided list (delete + insert),
 * and propagate the same allocation rows to EVERY other pool in the same group.
 *
 * Task B6 — Group-level allocation propagation:
 * A key allocated to any pool of group G should be able to call any other
 * pool's model in G and have fair-share enforced. The mechanism is propagation:
 * we write the identical key/weight/cap/policy rows to every pool in the group
 * so that whichever pool's model the key calls, that pool already has the
 * allocation row for the key → enforceQuotaShare finds it and applies weight.
 *
 * Propagation semantics:
 * - The target pool (poolId) is the authoritative source; its allocations replace
 *   the allocations in every sibling pool in the same group.
 * - Idempotent: delete + insert per pool (same as the original single-pool upsert).
 * - Single-pool group: trivially correct — the group loop has exactly one pool.
 * - Cross-group isolation: pools in OTHER groups are never touched.
 *
 * Exclusivity reconciliation occurs for each affected pool in the same transaction.
 *
 * Combo sync (Phase B2):
 * Only the target pool triggers syncQuotaCombosGuarded. Sibling pools are already
 * synced whenever they themselves are created/updated; propagation only affects
 * allocation rows, not the pool's combo catalog.
 *
 * Runs atomically: all pool writes are inside a single SQLite transaction.
 */
export function upsertAllocations(poolId: string, allocations: PoolAllocation[]): void {
  if (deletingPools.has(poolId)) return;

  const database = getDb();

  // Normalize: when all weights are 0, distribute equally so the pool is usable
  // without requiring a manual re-save. Persists the normalized weights.
  const totalWeight = allocations.reduce(
    (s, a) => s + (Number.isFinite(a.weight) ? a.weight : 0),
    0,
  );
  const normalizedAllocations =
    totalWeight === 0 && allocations.length > 0
      ? allocations.map((a) => ({ ...a, weight: 100 / allocations.length }))
      : allocations;

  // Resolve the target pool's group so we can propagate to siblings.
  // Defensive: fall back to [poolId] (single-pool semantics) if pool not found.
  const targetPool = database
    .prepare<PoolRow>(
      "SELECT id, connection_id, name, group_id, created_at, exclusive FROM quota_pools WHERE id = ?",
    )
    .get(poolId);

  // Collect all pools in the group (includes the target pool itself).
  // If the pool has no group or is not found, default to writing only poolId.
  let poolIdsInGroup: string[] = [poolId];
  if (targetPool?.group_id) {
    const groupRows = database
      .prepare<{ id: string }>("SELECT id FROM quota_pools WHERE group_id = ?")
      .all(targetPool.group_id);
    if (groupRows.length > 0) {
      poolIdsInGroup = groupRows.map((r) => r.id);
    }
  }

  const doUpsert = database.transaction(() => {
    const insert = database.prepare(
      `INSERT INTO quota_allocations (pool_id, api_key_id, weight, cap_value, cap_unit, policy)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const pid of poolIdsInGroup) {
      const previousIds = getAllocations(pid).map(a => a.apiKeyId);
      database.prepare("DELETE FROM quota_allocations WHERE pool_id = ?").run(pid);
      for (const alloc of normalizedAllocations) {
        insert.run(
          pid,
          alloc.apiKeyId,
          alloc.weight,
          alloc.capValue ?? null,
          alloc.capUnit ?? null,
          alloc.policy,
        );
      }
      const pool = database.prepare<{ exclusive: number | null }>("SELECT exclusive FROM quota_pools WHERE id = ?").get(pid);
      if (!pool) throw new Error(`Quota pool not found: ${pid}`);
      if (pool.exclusive == null) throw new Error(`Quota pool exclusivity is unknown: ${pid}; explicitly set exclusive before changing allocations`);
      reconcileExclusiveKeys(database, pid, previousIds, normalizedAllocations.map(a => a.apiKeyId), Boolean(pool.exclusive));
    }
  });
  doUpsert();
  clearApiKeyCaches();

  // Phase B2: fire-and-forget combo sync for the target pool only; failures are
  // logged but never thrown. Sibling pools' combos are synced on their own lifecycle.
  void serializeQuotaComboMaintenance(poolId, () => syncQuotaCombosGuarded(poolId));
}

/**
 * List all allocations across all pools where apiKeyId is assigned.
 * Returns pairs of { poolId, allocation }.
 */
export function listAllocationsForApiKey(
  apiKeyId: string,
): Array<{ poolId: string; allocation: PoolAllocation }> {
  const rows = getDb()
    .prepare<AllocationRow>(
      `SELECT pool_id, api_key_id, weight, cap_value, cap_unit, policy
       FROM quota_allocations
       WHERE api_key_id = ?`,
    )
    .all(apiKeyId);
  return rows.map((row) => ({ poolId: row.pool_id, allocation: rowToAllocation(row) }));
}
