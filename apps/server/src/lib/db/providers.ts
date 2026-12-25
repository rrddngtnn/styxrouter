/**
 * db/providers.js — Provider connections and nodes CRUD.
 */

import { v4 as uuidv4 } from "uuid";
import { getDbInstance, rowToCamel, cleanNulls } from "./core";
import { backupDbFile } from "./backup";
import { auditAdminChange } from "./adminAudit";
import {
  encrypt,
  decrypt,
  hasCurrentEncryptionKey,
  encryptConnectionFields,
  decryptConnectionFields,
  migrateLegacyEncryptedString,
} from "./encryption";
import { createLazyRowProxy } from "./providers/lazyConnectionView";
import { invalidateDbCache, getCachedRawProviderConnections } from "./readCache";
import { reorderConnections } from "./providers/deletion";
import {
  removeConnectionHealth,
  removeConnectionIndex,
} from "@styxrouter/open-sse/services/apiKeyRotator.ts";
import { invalidateReasoningRoutingRuleCache } from "./reasoningRoutingRules";
import { normalizeProviderSpecificData } from "@/lib/providers/requestDefaults";
import { ensureCodexFingerprintSeed } from "@styxrouter/open-sse/config/codexIdentity.ts";
import { bumpProxyConfigGeneration, getSettings } from "./settings";
import {
  getStoredManagementPassword,
  isBcryptHash,
  verifyManagementPassword,
} from "@/lib/auth/managementPassword";
import {
  webSessionCredentialKey,
  parseProviderSpecificData,
  isMatchingOauthIdentity,
} from "./webSessionDedup";
import { pickCodexConnectionForUser } from "@/lib/oauth/utils/codexConnectionSelection";
import { reconcileCodexUsageHistory } from "./providers/usageIdentityReconciliation";
import { reconcileCodexContextWindowsInTransaction } from "../contextWindowResolver";

/**
 * normalizeProviderSpecificData + the Codex fingerprint-seed invariant: Codex
 * OAuth connections whose convergence mode derives account-scoped identities
 * (device/session/full — the default session included) carry a persisted
 * random seed (`codexFingerprintSeed`) as the derivation source. Created here
 * at the persistence choke point so every write path (manual create, OAuth
 * persist, edit, import) is covered; the seed is never regenerated once valid,
 * so identities stay put across saves. Pre-seed connections rotate from the
 * legacy connection-id derivation exactly once on their next write — the
 * StyxRouter analog of sub2api's migration-225 backfill (v0.1.178, #5696).
 */
function normalizeConnectionProviderSpecificData(
  provider: string | null,
  providerSpecificData: unknown,
  credentials: { accessToken?: unknown; refreshToken?: unknown },
  existingProviderSpecificData?: unknown
) {
  const normalized = normalizeProviderSpecificData(provider, providerSpecificData);
  if (provider !== "codex") return normalized;
  return ensureCodexFingerprintSeed(
    normalized,
    credentials,
    (existingProviderSpecificData as Record<string, unknown> | null) ?? null
  );
}
import {
  ACCOUNT_ORDER_SQL,
  ACCOUNT_RANK_SQL,
  withNullableMaxConcurrent,
  withNullableQuotaWindowThresholds,
  withNullableRateLimitOverrides,
  normalizeBooleanColumn,
  sanitizeRateLimitOverrides,
  serializeJsonField,
  toRecord,
  sanitizeQuotaWindowThresholds,
  toStringOrNull,
  toNumberOrZero,
} from "./providers/columns";

type JsonRecord = Record<string, unknown>;

const CONNECTION_CREDENTIAL_FIELDS = ["apiKey", "accessToken", "refreshToken", "idToken"] as const;

/** Thrown when a write would store the dashboard login password as a provider credential. */
export class ManagementPasswordAsCredentialError extends Error {
  readonly code = "MANAGEMENT_PASSWORD_AS_CREDENTIAL" as const;

  constructor() {
    super(
      "That value is the dashboard login password, not a provider API key. Storing it would " +
        "send it upstream on every request routed through this connection."
    );
    this.name = "ManagementPasswordAsCredentialError";
  }
}

/**
 * Refuse to store the dashboard login password as a connection API key.
 *
 * A browser that autofills the management password into the API-key field
 * produces a connection whose credential authenticates against nothing, and
 * every request routed through it comes back 401. Rejecting it in the form
 * would not be enough: the same autofill fires again while an operator is
 * repairing the connection by hand, so the refusal has to sit on the write
 * path that all of those forms funnel into.
 *
 * By default only an actual match blocks the write; legacy callers tolerate
 * settings or bcrypt failures. Security-sensitive imports opt into fail-closed
 * handling, which suppresses exception details and aborts before persistence.
 *
 * Deliberately narrower than CONNECTION_CREDENTIAL_FIELDS. The OAuth tokens
 * arrive from a provider's token endpoint, and the refresh path writes them
 * back through updateProviderConnection on every renewal, so checking them
 * would put a bcrypt round on a renewal path to defend a field no autofill
 * reaches. apiKey is the only credential an operator types into a form.
 */
export async function assertApiKeyIsNotManagementPassword(apiKey: unknown, options?: { failClosed?: boolean }): Promise<void> {
  if (typeof apiKey !== "string") return;
  const trimmed = apiKey.trim();
  if (!trimmed) return;

  try {
    const settings = (await getSettings()) as JsonRecord;
    const stored = getStoredManagementPassword(settings);
    // Only a stored bcrypt hash is comparable. A fresh install that has never
    // bootstrapped a password has nothing to collide with.
    if (!isBcryptHash(stored)) return;
    // Both forms of the value, because neither the login route nor the
    // set-password route trims: a paste carries whitespace the password does
    // not have, and a password is allowed to carry whitespace of its own. The
    // second comparison only runs when the first fails on a different string.
    const matches =
      (await verifyManagementPassword(trimmed, stored)) ||
      (trimmed !== apiKey && (await verifyManagementPassword(apiKey, stored)));
    if (!matches) return;
  } catch (err) {
    if (options?.failClosed) throw new Error("Could not verify credential safety");
    console.warn(
      "[Providers] could not check the credential against the dashboard password:",
      err instanceof Error ? err.message : String(err)
    );
    return;
  }

  throw new ManagementPasswordAsCredentialError();
}

interface StatementLike<TRow = unknown> {
  all: (...params: unknown[]) => TRow[];
  get: (...params: unknown[]) => TRow | undefined;
  run: (...params: unknown[]) => { changes?: number };
}

interface DbLike {
  prepare: <TRow = unknown>(sql: string) => StatementLike<TRow>;
  transaction: <T>(fn: () => T) => () => T;
}

// Real column set for provider_connections (must match the CREATE TABLE in
// core.ts's SCHEMA_SQL). getProviderConnections()'s optional `columns`
// projection is interpolated directly into the SELECT clause, so every
// requested name must be validated against this allowlist before use —
// there is no current caller that passes untrusted input, but the
// projection API itself must never accept an arbitrary string.
export const PROVIDER_CONNECTIONS_COLUMNS = new Set([
  "id",
  "provider",
  "auth_type",
  "name",
  "email",
  "priority",
  "is_active",
  "access_token",
  "refresh_token",
  "expires_at",
  "token_expires_at",
  "scope",
  "project_id",
  "test_status",
  "error_code",
  "last_error",
  "last_error_at",
  "last_error_type",
  "last_error_source",
  "backoff_level",
  "rate_limited_until",
  "health_check_interval",
  "last_health_check_at",
  "last_tested",
  "api_key",
  "id_token",
  "provider_specific_data",
  "expires_in",
  "display_name",
  "global_priority",
  "default_model",
  "token_type",
  "consecutive_use_count",
  "rate_limit_protection",
  "last_used_at",
  "group",
  "max_concurrent",
  "proxy_enabled",
  "per_key_proxy_enabled",
  "quota_window_thresholds_json",
  "rate_limit_overrides_json",
  "created_at",
  "updated_at",
]);

// ──────────────── Provider Connections ────────────────

/**
 * Returns provider connections as lazy-decrypting proxies: encrypted
 * credential fields (apiKey, accessToken, refreshToken, idToken) are only
 * decrypted on first property access, not eagerly for every row. Column-
 * projected reads (`columns` passed) bypass the raw-row cache — the cache
 * key doesn't account for projection, so a projected read could otherwise
 * poison the cache for a subsequent full-row read of the same filter.
 *
 * When `limit`/`offset` are provided, the cache is also bypassed since
 * the cache key doesn't account for pagination.
 */
export async function getProviderConnections(
  filter: JsonRecord = {},
  limit?: number,
  offset?: number,
  columns?: string[]
) {
  const useCache = !columns?.length && limit === undefined && offset === undefined;
  const raw = useCache
    ? await getCachedRawProviderConnections(filter)
    : await getRawProviderConnections(filter, limit, offset, columns);
  return raw.map(createLazyRowProxy);
}

/**
 * Same as getProviderConnections but WITHOUT decryptConnectionFields.
 * Returns raw rows with encrypted credential fields intact — callers
 * that only need metadata (id, priority, backoffLevel, etc.) avoid
 * the O(n) AES-GCM decrypt cost on every cache fill.
 *
 * Used by the lazy-decryption path in auth selection (auth.ts) where
 * 10k+ connections are filtered in JS but only 1 needs its apiKey
 * decrypted.
 *
 * @param limit — Optional SQL LIMIT clause to cap rows returned
 * @param offset — Optional SQL OFFSET for pagination
 */
export async function getRawProviderConnections(
  filter: JsonRecord = {},
  limit?: number,
  offset?: number,
  columns?: string[]
) {
  const db = getDbInstance() as unknown as DbLike;
  let selectCols = "*";
  if (!columns?.length) {
    // `node:sqlite` throws while materializing a raw INTEGER outside JS's safe
    // range. Build the full projection from the live schema and sanitize only
    // priority, while retaining columns added by later migrations.
    const schema = db.prepare("PRAGMA table_info(provider_connections)").all() as Array<{ name?: unknown }>;
    const identifiers = schema
      .map(column => typeof column.name === "string" ? column.name : "")
      .filter(Boolean);
    if (identifiers.length > 0) {
      selectCols = identifiers.map(column => column === "priority"
        ? ACCOUNT_RANK_SQL
        : column === "group" ? '"group"' : `"${column.replaceAll('"', '""')}"`).join(", ");
    }
  }
  if (columns?.length) {
    const invalidColumns = columns.filter((col) => !PROVIDER_CONNECTIONS_COLUMNS.has(col));
    if (invalidColumns.length > 0) {
      throw new Error(
        `getProviderConnections: invalid column(s) requested: ${invalidColumns.join(", ")}`
      );
    }
    // "group" is a reserved SQL keyword — the schema declares it quoted, so
    // it must be re-quoted here too or the generated SELECT is a syntax error.
    selectCols = columns.map(col => col === "priority" ? ACCOUNT_RANK_SQL : col === "group" ? `"group"` : col).join(", ");
  }
  let sql = `SELECT ${selectCols} FROM provider_connections`;
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (filter.provider) {
    conditions.push("provider = @provider");
    params.provider = filter.provider;
  }
  if (filter.isActive !== undefined) {
    conditions.push("is_active = @isActive");
    params.isActive = filter.isActive ? 1 : 0;
  }
  if (filter.authType) {
    conditions.push("auth_type = @authType");
    params.authType = filter.authType;
  }

  if (conditions.length > 0) {
    sql += " WHERE " + conditions.join(" AND ");
  }
  sql += ` ${ACCOUNT_ORDER_SQL}`;
  if (limit !== undefined) {
    sql += " LIMIT @limit OFFSET @offset";
    params.limit = limit;
    params.offset = offset ?? 0;
  }

  const rows = db.prepare(sql).all(params);
  return rows.map((r) => {
    const camelRow = rowToCamel(r);
    return withNullableRateLimitOverrides(
      withNullableQuotaWindowThresholds(
        withNullableMaxConcurrent(cleanNulls(camelRow), camelRow),
        camelRow
      ),
      camelRow
    );
  });
}

export function getProviderConnectionsCount(filter: JsonRecord = {}): number {
  const db = getDbInstance() as unknown as DbLike;
  let sql = "SELECT count(*) as cnt FROM provider_connections";
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (filter.provider) {
    conditions.push("provider = @provider");
    params.provider = filter.provider;
  }
  if (filter.isActive !== undefined) {
    conditions.push("is_active = @isActive");
    params.isActive = filter.isActive ? 1 : 0;
  }
  if (filter.authType) {
    conditions.push("auth_type = @authType");
    params.authType = filter.authType;
  }

  if (conditions.length > 0) {
    sql += " WHERE " + conditions.join(" AND ");
  }

  const row = db.prepare(sql).get(params) as { cnt: number };
  return row.cnt;
}

export async function getProviderConnectionById(id: string) {
  const db = getDbInstance() as unknown as DbLike;
  const row = db.prepare("SELECT * FROM provider_connections WHERE id = ?").get(id);
  if (!row) return null;

  const camelRow = rowToCamel(row);
  return decryptConnectionFields(
    withNullableRateLimitOverrides(
      withNullableQuotaWindowThresholds(
        withNullableMaxConcurrent(cleanNulls(camelRow), camelRow),
        camelRow
      ),
      camelRow
    )
  );
}

// #3368 PR6 — dedup web-session cookie/token credentials on connection create.
// Re-importing the same session (e.g. via bulk web-session import) under a
// different or blank name must update the existing connection instead of
// inserting a duplicate, mirroring the apikey dedup (#3023). Extracted from
// createProviderConnection to keep that function below the complexity baseline.
// provider_specific_data is plaintext JSON, so the value is compared directly
// without decryption.
function findExistingCookieConnection(
  db: DbLike,
  provider: unknown,
  name: unknown,
  normalizedProviderSpecificData: unknown
): JsonRecord | null {
  // 1) Name-based upsert for parity with the apikey path.
  if (name) {
    const byName =
      (db
        .prepare(
          "SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'cookie' AND name = ?"
        )
        .get(provider, name) as JsonRecord | undefined) || null;
    if (byName) return byName;
  }
  // 2) Credential-value dedup against existing cookie rows.
  const newCredKey = webSessionCredentialKey(normalizedProviderSpecificData);
  if (!newCredKey) return null;
  const cookieRows = db
    .prepare("SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'cookie'")
    .all(provider) as JsonRecord[];
  for (const row of cookieRows) {
    const psd = parseProviderSpecificData(row.provider_specific_data);
    if (psd && webSessionCredentialKey(psd) === newCredKey) return row;
  }
  return null;
}

export async function createProviderConnection(data: JsonRecord) {
  await assertApiKeyIsNotManagementPassword(data.apiKey);
  const db = getDbInstance() as unknown as DbLike;
  const now = new Date().toISOString();
  const normalizedProviderSpecificData = normalizeConnectionProviderSpecificData(
    toStringOrNull(data.provider),
    data.providerSpecificData,
    data
  );

  let existing: JsonRecord | null = null;
  let promotedCodexIdentity = false;

  const providerSpecificData = toRecord(data.providerSpecificData);
  const workspaceId = toStringOrNull(providerSpecificData.workspaceId);
  const chatgptUserId = toStringOrNull(providerSpecificData.chatgptUserId);

  if (data.authType === "oauth" && data.provider === "codex" && chatgptUserId) {
    const strongSql = workspaceId
      ? "SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'oauth' AND json_extract(provider_specific_data, '$.workspaceId') = ? AND json_extract(provider_specific_data, '$.chatgptUserId') = ?"
      : "SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'oauth' AND (json_extract(provider_specific_data, '$.workspaceId') IS NULL OR json_extract(provider_specific_data, '$.workspaceId') = '') AND json_extract(provider_specific_data, '$.chatgptUserId') = ?";
    existing =
      ((workspaceId
        ? db.prepare(strongSql).get(data.provider, workspaceId, chatgptUserId)
        : db.prepare(strongSql).get(data.provider, chatgptUserId)) as JsonRecord | undefined) ||
      null;

    if (!existing && workspaceId) {
      const workspaceMatches = db
        .prepare(
          `SELECT * FROM provider_connections
           WHERE provider = ? AND auth_type = 'oauth'
             AND json_extract(provider_specific_data, '$.workspaceId') = ?
           ORDER BY created_at`
        )
        .all(data.provider, workspaceId) as JsonRecord[];
      existing = pickCodexConnectionForUser(
        workspaceMatches,
        chatgptUserId,
        toStringOrNull(data.email)
      );
      promotedCodexIdentity = existing !== null;
    }
  } else if (data.authType === "oauth" && data.email) {
    if (data.provider === "codex") {
      if (workspaceId) {
        existing =
          (db
            .prepare(
              `SELECT * FROM provider_connections
               WHERE provider = ? AND auth_type = 'oauth'
                 AND json_extract(provider_specific_data, '$.workspaceId') = ?
                 AND email = ?
               LIMIT 1`
            )
            .get(data.provider, workspaceId, data.email) as JsonRecord | undefined) || null;
      }
    } else {
      // For other providers (or Codex without workspaceId), match on email —
      // disambiguated by providerSpecificData.username and/or
      // providerSpecificData.profileArn when present on both sides. Two
      // different IdPs (or two distinct Kiro/AWS profiles authenticated via
      // the same email-carrying IdP) can share the same email address;
      // matching on email alone would silently overwrite the other
      // account's connection on the second login. Only fall back to the
      // bare email-only match when neither side carries a username/profileArn
      // (legacy rows created before this disambiguation existed).
      const incomingUsername = toStringOrNull(providerSpecificData.username);
      const incomingProfileArn = toStringOrNull(providerSpecificData.profileArn);
      const emailMatches = db
        .prepare(
          "SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'oauth' AND email = ?"
        )
        .all(data.provider, data.email) as JsonRecord[];
      existing =
        emailMatches.find((row) =>
          isMatchingOauthIdentity(row, incomingUsername, incomingProfileArn)
        ) || null;
    }
  } else if (data.authType === "apikey") {
    // Name-based upsert (existing behavior): same provider + same name → update.
    if (data.name) {
      existing =
        (db
          .prepare(
            "SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'apikey' AND name = ?"
          )
          .get(data.provider, data.name) as JsonRecord | undefined) || null;
    }
    // #3023 — dedup by API key value: re-adding the same key (under a different
    // or blank name) must update the existing connection, not insert a duplicate
    // row. Stored keys use non-deterministic AES-GCM, so ciphertext can't be
    // compared directly — decrypt each apikey row for this provider and match the
    // plaintext (trimmed) instead.
    const newApiKey = typeof data.apiKey === "string" ? data.apiKey.trim() : "";
    if (!existing && newApiKey) {
      const apiKeyRows = db
        .prepare("SELECT * FROM provider_connections WHERE provider = ? AND auth_type = 'apikey'")
        .all(data.provider) as JsonRecord[];
      for (const row of apiKeyRows) {
        const decrypted = decryptConnectionFields(toRecord(rowToCamel(row)));
        if (toStringOrNull(decrypted.apiKey)?.trim() === newApiKey) {
          existing = row;
          break;
        }
      }
    }
  } else if (data.authType === "cookie") {
    existing = findExistingCookieConnection(
      db,
      data.provider,
      data.name,
      normalizedProviderSpecificData
    );
  } else if (data.authType === "access_token") {
    // #1290 — bare access-token imports (e.g. a raw ChatGPT website access
    // token with no refresh token) are intentionally never deduped: every
    // import creates a new connection. Unlike oauth (workspace+email) or
    // apikey (key-value) imports, a bare access token has no refresh token
    // and no stable long-lived identity to safely dedup against — matching
    // on email alone here would risk silently overwriting an existing full
    // oauth connection for the same account.
  }

  if (existing) {
    const existingId = toStringOrNull(existing.id);
    if (!existingId) return null;
    let merged: JsonRecord = {};
    (db as unknown as ReturnType<typeof getDbInstance>).immediate(() => {
      const current = db.prepare("SELECT * FROM provider_connections WHERE id = ?").get(existingId);
      if (!current) throw new Error("Connection disappeared during upsert");
      const rawExisting = toRecord(rowToCamel(current));
      const decryptedExisting = decryptConnectionFields({ ...rawExisting });
      merged = { ...decryptedExisting, ...data, updatedAt: now };
      if (Object.hasOwn(data, "providerSpecificData")) {
        const previous = toRecord(decryptedExisting.providerSpecificData);
        const incoming = { ...toRecord(data.providerSpecificData) };
        delete incoming.tags;
        if (Object.hasOwn(previous, "tags")) incoming.tags = previous.tags;
        merged.providerSpecificData = incoming;
      }
      merged.providerSpecificData = normalizeConnectionProviderSpecificData(
        toStringOrNull(merged.provider), merged.providerSpecificData, merged,
        decryptedExisting.providerSpecificData
      );
      const persistence: JsonRecord = { ...merged };
      for (const field of CONNECTION_CREDENTIAL_FIELDS) {
        if (!Object.hasOwn(data, field)) persistence[field] = rawExisting[field];
      }
      if (promotedCodexIdentity) {
        reconcileCodexUsageHistory(db, {
          connectionId: existingId,
          existing: toRecord(current),
          merged,
          matchedExistingCodexByWorkspace: true,
        });
      }
      _updateConnectionRow(db, existingId, encryptConnectionFields(persistence));
      if (typeof data.priority === "number") normalizeWrittenPriority(db, existingId, merged);
    });
    invalidateDbCache("connections");
    backupDbFile("pre-write");
    return withNullableRateLimitOverrides(
      withNullableQuotaWindowThresholds(
        withNullableMaxConcurrent(cleanNulls(merged), merged),
        merged
      ),
      merged
    );
  }

  // Generate name: prefer explicit name, then email, then a stable short-ID label.
  // Avoid sequential "Account N" — it reassigns when accounts are deleted/reordered.
  let connectionName = data.name || null;
  if (!connectionName && (data.authType === "oauth" || data.authType === "access_token")) {
    if (data.email) {
      connectionName = data.email as string;
    } else if (data.displayName) {
      connectionName = data.displayName as string;
    }
    // Otherwise leave null — UI will fall back to getAccountDisplayName() → "Account #<id>"
  }

  const connection: Record<string, unknown> = {
    id: uuidv4(),
    provider: data.provider,
    authType: data.authType || "oauth",
    name: connectionName,
    priority: data.priority,
    isActive: data.isActive !== undefined ? data.isActive : true,
    createdAt: now,
    updatedAt: now,
    proxyEnabled: normalizeBooleanColumn(data.proxyEnabled, true),
    perKeyProxyEnabled: normalizeBooleanColumn(data.perKeyProxyEnabled, false),
    quotaVisible: normalizeBooleanColumn(data.quotaVisible, true),
  };

  // Optional fields
  const optionalFields = [
    "displayName",
    "email",
    "globalPriority",
    "defaultModel",
    "accessToken",
    "refreshToken",
    "expiresAt",
    "tokenExpiresAt",
    "tokenType",
    "scope",
    "idToken",
    "projectId",
    "apiKey",
    "testStatus",
    "lastTested",
    "lastError",
    "lastErrorAt",
    "lastErrorType",
    "lastErrorSource",
    "rateLimitedUntil",
    "expiresIn",
    "errorCode",
    "consecutiveUseCount",
    "rateLimitProtection",
    "group",
    "maxConcurrent",
    "proxyEnabled",
    "perKeyProxyEnabled",
    "quotaVisible",
    "quotaWindowThresholds",
    "rateLimitOverrides",
    "healthCheckInterval",
  ];
  for (const field of optionalFields) {
    if (data[field] !== undefined && data[field] !== null) {
      connection[field] = data[field];
    }
  }
  if (normalizedProviderSpecificData && Object.keys(normalizedProviderSpecificData).length > 0) {
    connection.providerSpecificData = normalizedProviderSpecificData;
  }
  // Sanitize the window-thresholds map up front so the in-memory `connection`
  // matches the row we're about to insert. The serialize path runs the same
  // sanitizer on the way to SQLite. Assigning null (when sanitize collapses
  // to no-overrides) keeps the field present on the returned object so the
  // UI can tell "field was read, no overrides" apart from "field absent."
  if ("quotaWindowThresholds" in connection) {
    const result = sanitizeQuotaWindowThresholds(connection.quotaWindowThresholds);
    if (result.rejected.length > 0) {
      throw new Error(
        `Refusing to persist quotaWindowThresholds with rejected keys: ${result.rejected.join(", ")}`
      );
    }
    connection.quotaWindowThresholds = result.sanitized;
  }

  // Same sanitization for rateLimitOverrides — keep in-memory representation
  // in sync with what gets persisted. Reject (don't silently drop) invalid
  // keys/values so a direct DB writer can't lose operator intent.
  if ("rateLimitOverrides" in connection) {
    const result = sanitizeRateLimitOverrides(connection.rateLimitOverrides);
    if (result.rejected.length > 0) {
      throw new Error(
        `Refusing to persist rateLimitOverrides with rejected keys: ${result.rejected.join(", ")}`
      );
    }
    connection.rateLimitOverrides = result.sanitized;
  }

  const providerId = toStringOrNull(data.provider);
  (db as unknown as ReturnType<typeof getDbInstance>).immediate(() => {
    if (!connection.priority) {
      const max = db.prepare("SELECT MAX(priority) as maxP FROM provider_connections WHERE provider = ?").get(data.provider);
      connection.priority = toNumberOrZero(toRecord(max).maxP) + 1;
    }
    _insertConnectionRow(db, encryptConnectionFields({ ...connection }));
    if (providerId) normalizeWrittenPriority(db, String(connection.id), connection);
  });
  backupDbFile("pre-write");
  invalidateDbCache("connections"); // Bust connections read cache

  return withNullableRateLimitOverrides(
    withNullableQuotaWindowThresholds(
      withNullableMaxConcurrent(cleanNulls(connection), connection),
      connection
    ),
    connection
  );
}

// The requested position can collide with an existing rank or exceed the pool.
// Keep the returned object in sync with the normalized row within the write lock.
function normalizeWrittenPriority(db: DbLike, id: string, record: JsonRecord) {
  const provider = toStringOrNull(record.provider);
  if (!provider || typeof record.priority !== "number") return;
  reorderConnections(db, provider, { id, priority: record.priority });
  record.priority = db.prepare<{ priority: number }>("SELECT priority FROM provider_connections WHERE id = ?").get(id)!.priority;
}

function _insertConnectionRow(db: DbLike, conn: JsonRecord) {
  db.prepare(
    `
    INSERT INTO provider_connections (
      id, provider, auth_type, name, email, priority, is_active,
      access_token, refresh_token, expires_at, token_expires_at,
      scope, project_id, test_status, error_code, last_error,
      last_error_at, last_error_type, last_error_source, backoff_level,
      rate_limited_until, health_check_interval, last_health_check_at,
      last_tested, api_key, id_token, provider_specific_data,
      expires_in, display_name, global_priority, default_model,
      token_type, consecutive_use_count, rate_limit_protection, last_used_at, "group", max_concurrent,
      proxy_enabled, per_key_proxy_enabled, quota_visible, quota_window_thresholds_json, rate_limit_overrides_json,
      created_at, updated_at
    ) VALUES (
      @id, @provider, @authType, @name, @email, @priority, @isActive,
      @accessToken, @refreshToken, @expiresAt, @tokenExpiresAt,
      @scope, @projectId, @testStatus, @errorCode, @lastError,
      @lastErrorAt, @lastErrorType, @lastErrorSource, @backoffLevel,
      @rateLimitedUntil, @healthCheckInterval, @lastHealthCheckAt,
      @lastTested, @apiKey, @idToken, @providerSpecificData,
      @expiresIn, @displayName, @globalPriority, @defaultModel,
      @tokenType, @consecutiveUseCount, @rateLimitProtection, @lastUsedAt, @group, @maxConcurrent,
      @proxyEnabled, @perKeyProxyEnabled, @quotaVisible, @quotaWindowThresholdsJson, @rateLimitOverridesJson,
      @createdAt, @updatedAt
    )
  `
  ).run({
    id: conn.id,
    provider: conn.provider,
    authType: conn.authType || null,
    name: conn.name || null,
    email: conn.email || null,
    priority: conn.priority || 0,
    isActive: conn.isActive === false ? 0 : 1,
    accessToken: conn.accessToken || null,
    refreshToken: conn.refreshToken || null,
    expiresAt: conn.expiresAt || null,
    tokenExpiresAt: conn.tokenExpiresAt || null,
    scope: conn.scope || null,
    projectId: conn.projectId || null,
    testStatus: conn.testStatus || null,
    errorCode: conn.errorCode || null,
    lastError: conn.lastError || null,
    lastErrorAt: conn.lastErrorAt || null,
    lastErrorType: conn.lastErrorType || null,
    lastErrorSource: conn.lastErrorSource || null,
    backoffLevel: conn.backoffLevel || 0,
    rateLimitedUntil: conn.rateLimitedUntil || null,
    healthCheckInterval: conn.healthCheckInterval ?? null,
    lastHealthCheckAt: conn.lastHealthCheckAt || null,
    lastTested: conn.lastTested || null,
    apiKey: conn.apiKey || null,
    idToken: conn.idToken || null,
    providerSpecificData: conn.providerSpecificData
      ? JSON.stringify(conn.providerSpecificData)
      : null,
    expiresIn: conn.expiresIn || null,
    displayName: conn.displayName || null,
    globalPriority: conn.globalPriority || null,
    defaultModel: conn.defaultModel || null,
    tokenType: conn.tokenType || null,
    consecutiveUseCount: conn.consecutiveUseCount || 0,
    rateLimitProtection:
      conn.rateLimitProtection === true || conn.rateLimitProtection === 1 ? 1 : 0,
    lastUsedAt: conn.lastUsedAt || null,
    group: conn.group || null,
    maxConcurrent: conn.maxConcurrent ?? null,
    proxyEnabled: normalizeBooleanColumn(conn.proxyEnabled, true) ? 1 : 0,
    perKeyProxyEnabled: normalizeBooleanColumn(conn.perKeyProxyEnabled, false) ? 1 : 0,
    quotaVisible: normalizeBooleanColumn(conn.quotaVisible, true) ? 1 : 0,
    quotaWindowThresholdsJson: serializeJsonField(conn.quotaWindowThresholds),
    rateLimitOverridesJson: serializeJsonField(conn.rateLimitOverrides),
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  });
}

// Assembles the `.run()` params for _updateConnectionRow's UPDATE statement.
// Split out purely to keep _updateConnectionRow under the max-lines-per-function
// gate — same field mapping/normalization as before, just relocated.
function _buildUpdateConnectionRowParams(id: string, data: JsonRecord, now: unknown) {
  return {
    id,
    provider: data.provider,
    authType: data.authType || null,
    name: data.name || null,
    email: data.email || null,
    priority: data.priority || 0,
    isActive: data.isActive === false ? 0 : 1,
    accessToken: data.accessToken || null,
    refreshToken: data.refreshToken || null,
    expiresAt: data.expiresAt || null,
    tokenExpiresAt: data.tokenExpiresAt || null,
    scope: data.scope || null,
    projectId: data.projectId || null,
    testStatus: data.testStatus || null,
    errorCode: data.errorCode || null,
    lastError: data.lastError || null,
    lastErrorAt: data.lastErrorAt || null,
    lastErrorType: data.lastErrorType || null,
    lastErrorSource: data.lastErrorSource || null,
    backoffLevel: data.backoffLevel || 0,
    rateLimitedUntil: data.rateLimitedUntil || null,
    healthCheckInterval: data.healthCheckInterval ?? null,
    lastHealthCheckAt: data.lastHealthCheckAt || null,
    lastTested: data.lastTested || null,
    apiKey: data.apiKey || null,
    idToken: data.idToken || null,
    providerSpecificData: data.providerSpecificData
      ? JSON.stringify(data.providerSpecificData)
      : null,
    expiresIn: data.expiresIn || null,
    displayName: data.displayName || null,
    globalPriority: data.globalPriority || null,
    defaultModel: data.defaultModel || null,
    tokenType: data.tokenType || null,
    consecutiveUseCount: data.consecutiveUseCount || 0,
    rateLimitProtection:
      data.rateLimitProtection === true || data.rateLimitProtection === 1 ? 1 : 0,
    lastUsedAt: data.lastUsedAt || null,
    group: data.group || null,
    maxConcurrent: data.maxConcurrent ?? null,
    quotaWindowThresholdsJson: serializeJsonField(data.quotaWindowThresholds),
    proxyEnabled: normalizeBooleanColumn(data.proxyEnabled, true) ? 1 : 0,
    perKeyProxyEnabled: normalizeBooleanColumn(data.perKeyProxyEnabled, false) ? 1 : 0,
    quotaVisible: normalizeBooleanColumn(data.quotaVisible, true) ? 1 : 0,
    rateLimitOverridesJson: serializeJsonField(data.rateLimitOverrides),
    lastPingAt: data.lastPingAt || null,
    lastPingedResetKey: data.lastPingedResetKey || null,
    updatedAt: now,
  };
}

function _updateConnectionRow(db: DbLike, id: string, data: JsonRecord) {
  const now = data.updatedAt || new Date().toISOString();
  db.prepare(
    `
    UPDATE provider_connections SET
      provider = @provider, auth_type = @authType, name = @name, email = @email,
      priority = @priority, is_active = @isActive, access_token = @accessToken,
      refresh_token = @refreshToken, expires_at = @expiresAt, token_expires_at = @tokenExpiresAt,
      scope = @scope, project_id = @projectId, test_status = @testStatus, error_code = @errorCode,
      last_error = @lastError, last_error_at = @lastErrorAt, last_error_type = @lastErrorType,
      last_error_source = @lastErrorSource, backoff_level = @backoffLevel,
      rate_limited_until = @rateLimitedUntil, health_check_interval = @healthCheckInterval,
      last_health_check_at = @lastHealthCheckAt, last_tested = @lastTested, api_key = @apiKey,
      id_token = @idToken, provider_specific_data = @providerSpecificData,
      expires_in = @expiresIn, display_name = @displayName, global_priority = @globalPriority,
      default_model = @defaultModel, token_type = @tokenType,
      consecutive_use_count = @consecutiveUseCount,
      rate_limit_protection = @rateLimitProtection,
      last_used_at = @lastUsedAt,
      "group" = @group,
      max_concurrent = @maxConcurrent,
      quota_window_thresholds_json = @quotaWindowThresholdsJson,
      proxy_enabled = @proxyEnabled,
      per_key_proxy_enabled = @perKeyProxyEnabled,
      quota_visible = @quotaVisible,
      rate_limit_overrides_json = @rateLimitOverridesJson,
      last_ping_at = @lastPingAt,
      last_pinged_reset_key = @lastPingedResetKey,
      updated_at = @updatedAt
    WHERE id = @id
  `
  ).run(_buildUpdateConnectionRowParams(id, data, now));
}

// Derive the new value and record the audit entry under the same write lock.
export function patchProviderConnectionTagsWithAudit(id: string, operation: "add" | "remove" | "replace", tags: string[]) {
  const db = getDbInstance();
  let result: { success: boolean; tags?: string[]; error?: string } = { success: false, error: "Connection not found" };
  db.immediate(() => {
    const row = db.prepare("SELECT provider_specific_data FROM provider_connections WHERE id = ?").get(id) as { provider_specific_data: string | null } | null;
    if (!row) return;
    const data = row.provider_specific_data ? JSON.parse(row.provider_specific_data) : {};
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid provider metadata");
    const current = Array.isArray(data.tags) ? data.tags : typeof data.tags === "string" ? data.tags.split(",").filter((tag: string) => tag.trim()) : [];
    if (current.some((tag: unknown) => typeof tag !== "string" || !tag.trim() || tag.trim().length > 64)) throw new Error("Invalid existing tags");
    const normalize = (values: string[]) => [...new Set(values.map(tag => tag.trim().toLowerCase()))];
    const incoming = normalize(tags);
    const existing = normalize(current);
    const next = operation === "replace" ? incoming : operation === "add" ? normalize([...existing, ...incoming]) : existing.filter(tag => !incoming.includes(tag));
    if (next.length > 50) { result = { success: false, error: "Too many tags" }; return; }
    data.tags = next;
    const now = new Date().toISOString();
    db.prepare("UPDATE provider_connections SET provider_specific_data = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(data), now, id);
    auditAdminChange(db, "connection.tags", id, { operation, tags: next }, now);
    result = { success: true, tags: next };
  });
  if (result.success) {
    invalidateDbCache("connections");
    bumpProxyConfigGeneration();
    backupDbFile("pre-write");
  }
  return result;
}

export function setProviderConnectionActiveWithAudit(id: string, isActive: boolean) {
  const db = getDbInstance();
  let success = false;
  db.immediate(() => {
    const now = new Date().toISOString();
    const updated = db.prepare("UPDATE provider_connections SET is_active = ?, updated_at = ? WHERE id = ?").run(isActive ? 1 : 0, now, id);
    if (!updated.changes) return;
    auditAdminChange(db, "connection.update", id, { isActive }, now);
    success = true;
  });
  if (success) {
    invalidateDbCache("connections");
    bumpProxyConfigGeneration();
  }
  return success ? { success: true, isActive } : { success: false, error: "Connection not found" };
}

export function releaseProviderConnectionCooldownWithAudit(id: string, preserveTerminal = true) {
  const db = getDbInstance();
  let success = false;
  db.immediate(() => {
    const now = new Date().toISOString();
    const terminalCondition = preserveTerminal ? "test_status IN ('banned', 'expired', 'credits_exhausted')" : "0";
    const updated = db.prepare(`UPDATE provider_connections SET
      backoff_level = 0,
      test_status = CASE WHEN ${terminalCondition} THEN test_status ELSE 'active' END,
      last_error = CASE WHEN ${terminalCondition} THEN last_error ELSE NULL END,
      last_error_at = CASE WHEN ${terminalCondition} THEN last_error_at ELSE NULL END,
      last_error_type = CASE WHEN ${terminalCondition} THEN last_error_type ELSE NULL END,
      last_error_source = CASE WHEN ${terminalCondition} THEN last_error_source ELSE NULL END,
      error_code = CASE WHEN ${terminalCondition} THEN error_code ELSE NULL END,
      rate_limited_until = NULL, updated_at = ? WHERE id = ?`).run(now, id);
    if (!updated.changes) return;
    auditAdminChange(db, "connection.release-cooldown", id, undefined, now);
    success = true;
  });
  if (success) {
    invalidateDbCache("connections");
    bumpProxyConfigGeneration();
  }
  return success ? { success: true } : { success: false, error: "Connection not found" };
}

export function renameProviderConnectionWithAudit(id: string, pattern: string, index: number) {
  const db = getDbInstance();
  let result: { success: boolean; name?: string; error?: string } = { success: false, error: "Connection not found" };
  db.immediate(() => {
    const row = db.prepare("SELECT name FROM provider_connections WHERE id = ?").get(id) as { name: string | null } | null;
    if (!row) return;
    const name = pattern.replace(/\{name\}|\{index\}/g, token => token === "{name}" ? String(row.name || "") : String(index)).trim();
    if (!name || name.length > 200) { result = { success: false, error: "Invalid resulting name" }; return; }
    const now = new Date().toISOString();
    db.prepare("UPDATE provider_connections SET name = ?, updated_at = ? WHERE id = ?").run(name, now, id);
    auditAdminChange(db, "connection.update", id, { name }, now);
    result = { success: true, name };
  });
  if (result.success) {
    invalidateDbCache("connections");
    bumpProxyConfigGeneration();
    backupDbFile("pre-write");
  }
  return result;
}

// Metadata snapshots do not own routing tags. Callers intentionally editing tags
// must opt in; the audited bulk-tag operation is the normal tag owner.
export async function updateProviderConnection(id: string, data: JsonRecord, options: { tags?: "replace" } = {}) {
  const db = getDbInstance() as unknown as DbLike;
  // The incoming value only. A connection that already holds the password has
  // to stay editable, or an operator cannot repair the one this guard exists
  // to prevent -- and re-checking the merged value would spend a bcrypt round
  // on every unrelated field edit.
  await assertApiKeyIsNotManagementPassword(data.apiKey);

  // Read and merge under the same cross-process write lock as the update.
  let result: { existing: unknown; merged: JsonRecord } | null = null;
  (db as unknown as ReturnType<typeof getDbInstance>).immediate(() => {
    const existing = db.prepare("SELECT * FROM provider_connections WHERE id = ?").get(id);
    if (!existing) return null;
    const existingCamel = toRecord(rowToCamel(existing));
    const merged: JsonRecord = {
      ...existingCamel,
      ...data,
      updatedAt: new Date().toISOString(),
    };
    // Imports promise encrypted-at-rest credentials even if the general DB
    // encryption helper is in development passthrough mode. Validate each new
    // secret before the transaction writes any part of the rotated pair.
    if ((existingCamel.providerSpecificData as any)?.importedToken) {
      for (const field of ["apiKey", "accessToken", "refreshToken", "idToken"] as const) {
        const value = data[field];
        if (typeof value !== "string" || !value) continue;
        if (!hasCurrentEncryptionKey() || value.startsWith("enc:v1:")) {
          throw new Error("Secure credential persistence unavailable");
        }
        const ciphertext = encrypt(value);
        if (typeof ciphertext !== "string" || !ciphertext.startsWith("enc:v1:") || decrypt(ciphertext, { quiet: true }) !== value) {
          throw new Error("Secure credential persistence unavailable");
        }
        merged[field] = ciphertext;
      }
    }
    if (Object.hasOwn(data, "providerSpecificData") && options.tags !== "replace") {
      const previous = toRecord(existingCamel.providerSpecificData);
      const incoming = { ...toRecord(data.providerSpecificData) };
      delete incoming.tags;
      if (Object.hasOwn(previous, "tags")) incoming.tags = previous.tags;
      merged.providerSpecificData = incoming;
    }
    merged.providerSpecificData = normalizeConnectionProviderSpecificData(
      toStringOrNull(merged.provider),
      merged.providerSpecificData,
      merged,
      existingCamel.providerSpecificData
    );
    // Mirror the sanitization the create path applies — keep the returned
    // object in lockstep with what we persist.
    if ("quotaWindowThresholds" in merged) {
      const result = sanitizeQuotaWindowThresholds(merged.quotaWindowThresholds);
      if (result.rejected.length > 0) {
        throw new Error(
          `Refusing to persist quotaWindowThresholds with rejected keys: ${result.rejected.join(", ")}`
        );
      }
      // For updates we always carry the key forward (even as null) so the read
      // path surfaces the cleared state to callers that merged it.
      merged.quotaWindowThresholds = result.sanitized;
    }
    if ("rateLimitOverrides" in merged) {
      const result = sanitizeRateLimitOverrides(merged.rateLimitOverrides);
      if (result.rejected.length > 0) {
        throw new Error(
          `Refusing to persist rateLimitOverrides with rejected keys: ${result.rejected.join(", ")}`
        );
      }
      merged.rateLimitOverrides = result.sanitized;
    }
    const existingRecord = toRecord(existing);

    reconcileCodexUsageHistory(db, {
      connectionId: id,
      existing: existingRecord,
      merged,
    });
    _updateConnectionRow(db, id, encryptConnectionFields({ ...merged }));
    if (typeof data.priority === "number") normalizeWrittenPriority(db, id, merged);
    if (data.isActive !== undefined && (existingRecord.provider === "codex" || merged.provider === "codex")) {
      if (normalizeBooleanColumn(data.isActive, true) !== normalizeBooleanColumn(existingCamel.isActive, true)) {
        (db as unknown as ReturnType<typeof getDbInstance>).prepare("DELETE FROM key_value WHERE namespace = 'codexSyncFence' AND key = ?").run(id);
      }
      reconcileCodexContextWindowsInTransaction();
    }
    result = { existing, merged };
  });
  const committed = result as { existing: unknown; merged: JsonRecord } | null;
  if (!committed) return null;
  const { merged } = committed;
  backupDbFile("pre-write");
  invalidateDbCache("connections"); // Bust connections read cache
  bumpProxyConfigGeneration();

  return withNullableRateLimitOverrides(
    withNullableQuotaWindowThresholds(
      withNullableMaxConcurrent(cleanNulls(merged), merged),
      merged
    ),
    merged
  );
}

export {
  updateCodexScopedQuotaState,
  updateCodexScopeCooldown,
} from "./providers/codexAccountState";

/**
 * Atomic conditional clear of recoverable error state on a connection row.
 *
 * Returns true when the row was cleared, false when a concurrent writer
 * (markAccountUnavailable, connectionRecovery tick, test, etc.) changed the
 * row between the caller's snapshot read and this UPDATE — in which case the
 * clear is skipped to preserve the freshest error state. Closes the TOCTOU
 * window in the quota-recovery path.
 *
 * CAS token = (test_status, last_error_at, rate_limited_until).
 * markAccountUnavailable always bumps last_error_at on every cooldown/error
 * write, so an unchanged last_error_at reliably indicates no concurrent write.
 */
export async function clearConnectionErrorIfUnchanged(
  id: string,
  expected: {
    testStatus: string | null | undefined;
    lastErrorAt: string | null | undefined;
    rateLimitedUntil: string | null | undefined;
  }
): Promise<boolean> {
  const db = getDbInstance() as unknown as DbLike;
  const result = db
    .prepare(
      `
    UPDATE provider_connections SET
      test_status = 'active',
      last_error = NULL,
      last_error_at = NULL,
      last_error_type = NULL,
      last_error_source = NULL,
      error_code = NULL,
      rate_limited_until = NULL,
      backoff_level = 0,
      updated_at = ?
    WHERE id = ?
      AND IFNULL(test_status, '') = ?
      AND IFNULL(last_error_at, '') = ?
      AND IFNULL(rate_limited_until, '') = ?
    `
    )
    .run(
      new Date().toISOString(),
      id,
      expected.testStatus ?? "",
      expected.lastErrorAt ?? "",
      expected.rateLimitedUntil ?? ""
    );
  const applied = (result.changes ?? 0) > 0;
  if (applied) {
    backupDbFile("pre-write");
    invalidateDbCache("connections");
    bumpProxyConfigGeneration();
  }
  return applied;
}

/**
 * Lightweight stat bump — updates lastUsedAt and consecutiveUseCount without
 * SELECT, re-encrypt, cache invalidation, or file backup.
 * Safe for the hot getProviderCredentials path where only usage stats change.
 * Fixes the cache-thrashing bug where every credential selection invalidated
 * the 5s TTL cache and paid 3000-row decryption cost on the next request.
 */
export async function touchConnectionLastUsed(
  id: string,
  consecutiveUseCount: number
): Promise<void> {
  if (!id) return;
  const db = getDbInstance() as unknown as DbLike;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE provider_connections SET
      last_used_at = @lastUsedAt,
      consecutive_use_count = @consecutiveUseCount,
      updated_at = @updatedAt
    WHERE id = @id`
  ).run({
    lastUsedAt: now,
    consecutiveUseCount,
    updatedAt: now,
    id,
  });
}

/**
 * Lightweight backoff reset — runs a targeted UPDATE without SELECT or re-encrypt.
 * Follows the `clearConnectionErrorIfUnchanged` pattern but without the CAS check,
 * since the caller already verified the connection is eligible for reset.
 * Resets all backoff/error columns so the connection re-enters the selection pool.
 * Does invalidateDbCache + bumpProxyConfigGeneration since backoff affects priority.
 */
export async function resetConnectionBackoff(id: string): Promise<void> {
  if (!id) return;
  const db = getDbInstance() as unknown as DbLike;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE provider_connections SET
      backoff_level = 0,
      test_status = 'active',
      last_error = NULL,
      last_error_at = NULL,
      last_error_type = NULL,
      last_error_source = NULL,
      error_code = NULL,
      updated_at = @updatedAt
    WHERE id = @id`
  ).run({
    updatedAt: now,
    id,
  });
  invalidateDbCache("connections");
  bumpProxyConfigGeneration();
}

export async function cleanupProviderConnections() {
  return 0;
}

export async function getDistinctGroups(): Promise<string[]> {
  const db = getDbInstance() as unknown as DbLike;
  const rows = db
    .prepare(
      'SELECT DISTINCT "group" FROM provider_connections WHERE "group" IS NOT NULL ORDER BY "group"'
    )
    .all() as Array<{ group?: string }>;
  return rows.map((r) => String(r.group ?? "")).filter(Boolean);
}

export { autoMigrateLegacyEncryptedConnections, getGheCopilotHosts } from "./providers/migrations";
export {
  deleteProviderConnection,
  deleteProviderConnections,
  deleteProviderConnectionsByProvider,
  reorderProviderConnections,
} from "./providers/deletion";

// ──────────────── Re-exports from leaf modules ────────────────

export {
  getProviderNodes,
  getProviderNodesCount,
  getProviderNodeById,
  resolveProviderNodeForConnection,
  createProviderNode,
  updateProviderNode,
  deleteProviderNode,
} from "./providers/nodes";
export {
  setConnectionRateLimitUntil,
  markConnectionRateLimitedUntil,
  clearConnectionRateLimit,
  getEffectiveQuotaUsage,
  clearStaleCrashCooldowns,
  formatResetCountdown,
  isConnectionRateLimited,
  getRateLimitedConnections,
} from "./providers/rateLimit";
