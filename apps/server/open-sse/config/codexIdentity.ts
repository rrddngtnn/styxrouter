import { createHash, randomUUID } from "node:crypto";

import { normalizeCodexSessionId } from "./codexClient.ts";
import { isCrossAccountCodexTurnState, readCodexTurnStateHeader } from "./codexTurnState.ts";

const CODEX_INSTALLATION_SALT = "styx-codex-installation";
const CODEX_SESSION_SEED_PREFIX = "styx:codex-session-id:v1:";
const CODEX_THREAD_SEED_PREFIX = "styx:codex-thread-id:v1:";
// v2 ids derive from the persisted per-connection seed, v1 ids from account attributes.
// Changing any prefix would change existing identities.
const CODEX_INSTALLATION_SEED_PREFIX_V2 = "styx:codex-installation:v2:";
const CODEX_SESSION_SEED_PREFIX_V2 = "styx:codex-session-id:v2:";
const CODEX_THREAD_SEED_PREFIX_V2 = "styx:codex-thread-id:v2:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const CODEX_FINGERPRINT_MODES = ["off", "device", "session", "full"] as const;
export type CodexFingerprintMode = (typeof CODEX_FINGERPRINT_MODES)[number];
export const CODEX_FINGERPRINT_MODE_KEY = "codexFingerprintMode";
/**
 * System-managed per-connection random seed used as the fingerprint
 * derivation source. Never sent upstream, stripped from API responses, and
 * preserved across connection updates.
 */
export const CODEX_FINGERPRINT_SEED_KEY = "codexFingerprintSeed";

export type CodexClientIdentity = {
  mode: CodexFingerprintMode;
  installationId: string;
  sessionId: string;
  threadId: string;
  turnId: string;
  windowId: string;
  turnStartedAtUnixMs: number;
};

type CodexIdentityOptions = {
  mode?: CodexFingerprintMode;
  accountKey?: string | null;
  isOAuth?: boolean;
};

function normalizeUuid(value: unknown): string | null {
  return typeof value === "string" && UUID_PATTERN.test(value.trim()) ? value.trim() : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized || null;
}

/** Keep the historical installation-id layout so existing accounts stay stable. */
function uuidFromLegacyInstallationValue(value: string): string {
  const hash = createHash("sha256").update(value).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** UUIDv4-shaped digest of `seed`; equal seeds always give equal ids. */
export function deriveStableUUIDv4(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0b0011) | 0b1000).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function accountSeed(
  providerSpecificData?: Record<string, unknown> | null,
  accountKey?: string | null
): string {
  return (
    nonEmptyString(accountKey) ||
    nonEmptyString(providerSpecificData?.connectionId) ||
    nonEmptyString(providerSpecificData?.workspaceId) ||
    nonEmptyString(providerSpecificData?.accountId) ||
    nonEmptyString(providerSpecificData?.email) ||
    "default"
  );
}

/** The persisted system-managed random seed, when present and a valid UUID. */
export function getCodexFingerprintSeed(
  providerSpecificData?: Record<string, unknown> | null
): string | null {
  return normalizeUuid(providerSpecificData?.[CODEX_FINGERPRINT_SEED_KEY]);
}

export function codexFingerprintModeRequiresSeed(mode: CodexFingerprintMode): boolean {
  return mode !== "off";
}

/**
 * Apply the seed rule before a connection is saved: any incoming seed is
 * discarded, a stored one is carried over, and one is generated only when the
 * connection's mode needs it.
 */
export function ensureCodexFingerprintSeed(
  providerSpecificData?: Record<string, unknown> | null,
  credentials?: { accessToken?: unknown; refreshToken?: unknown } | null,
  existingProviderSpecificData?: Record<string, unknown> | null
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...providerSpecificData };
  const suppliedByCaller = CODEX_FINGERPRINT_SEED_KEY in next;
  delete next[CODEX_FINGERPRINT_SEED_KEY];

  const isOAuth = isCodexOAuthCredentials(credentials);
  const seed =
    getCodexFingerprintSeed(existingProviderSpecificData) ??
    (codexFingerprintModeRequiresSeed(getCodexFingerprintMode(next, isOAuth)) ? randomUUID() : null);

  if (seed) return { ...next, [CODEX_FINGERPRINT_SEED_KEY]: seed };
  if (suppliedByCaller) return Object.keys(next).length > 0 ? next : undefined;
  return providerSpecificData ?? undefined;
}

function readNamedHeader(
  headers: Headers | Record<string, unknown> | null | undefined,
  name: string
): string {
  if (!headers) return "";
  if (headers instanceof Headers) return headers.get(name)?.trim() || "";
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

export function isCodexOAuthCredentials(
  credentials?: {
    accessToken?: unknown;
    refreshToken?: unknown;
  } | null
): boolean {
  return Boolean(
    nonEmptyString(credentials?.accessToken) || nonEmptyString(credentials?.refreshToken)
  );
}

export function getCodexFingerprintMode(
  providerSpecificData?: Record<string, unknown> | null,
  isOAuth = true
): CodexFingerprintMode {
  if (!isOAuth) return "off";
  const raw = (
    nonEmptyString(providerSpecificData?.[CODEX_FINGERPRINT_MODE_KEY]) ||
    nonEmptyString(providerSpecificData?.codex_fingerprint_mode) ||
    ""
  ).toLowerCase();
  return (CODEX_FINGERPRINT_MODES as readonly string[]).includes(raw)
    ? (raw as CodexFingerprintMode)
    : "session";
}

export function getCodexInstallationId(
  providerSpecificData?: Record<string, unknown> | null,
  accountKey?: string | null
): string {
  const explicit = normalizeUuid(providerSpecificData?.codexInstallationId);
  if (explicit) return explicit;

  const persistedSeed = getCodexFingerprintSeed(providerSpecificData);
  if (persistedSeed) {
    return deriveStableUUIDv4(`${CODEX_INSTALLATION_SEED_PREFIX_V2}${persistedSeed}`);
  }

  const legacyStableSource =
    nonEmptyString(providerSpecificData?.workspaceId) ||
    nonEmptyString(providerSpecificData?.accountId) ||
    nonEmptyString(providerSpecificData?.email);
  if (legacyStableSource) {
    return uuidFromLegacyInstallationValue(`${CODEX_INSTALLATION_SALT}:${legacyStableSource}`);
  }

  return deriveStableUUIDv4(
    `${CODEX_INSTALLATION_SALT}:${accountSeed(providerSpecificData, accountKey)}`
  );
}

/** The one session id shared by every client of a connection. */
export function getCodexConvergedSessionId(
  providerSpecificData?: Record<string, unknown> | null,
  accountKey?: string | null
): string {
  const seed = getCodexFingerprintSeed(providerSpecificData);
  return deriveStableUUIDv4(
    seed
      ? `${CODEX_SESSION_SEED_PREFIX_V2}${seed}`
      : `${CODEX_SESSION_SEED_PREFIX}${accountSeed(providerSpecificData, accountKey)}`
  );
}

/** Thread id for one client session, or "" when the client sent none. */
export function getCodexConvergedThreadId(
  clientSessionId: string | null,
  providerSpecificData?: Record<string, unknown> | null,
  accountKey?: string | null
): string {
  const client = nonEmptyString(clientSessionId);
  if (!client) return "";
  const seed = getCodexFingerprintSeed(providerSpecificData);
  const [prefix, owner] = seed
    ? [CODEX_THREAD_SEED_PREFIX_V2, seed]
    : [CODEX_THREAD_SEED_PREFIX, accountSeed(providerSpecificData, accountKey)];
  return deriveStableUUIDv4(`${prefix}${owner}:${client}`);
}

/** The client's own session id, accepted under either header spelling. */
export function getCodexClientSessionId(
  headers: Headers | Record<string, unknown> | null | undefined
): string | null {
  for (const name of ["session-id", "session_id"]) {
    const sessionId = normalizeCodexSessionId(readNamedHeader(headers, name));
    if (sessionId) return sessionId;
  }
  return null;
}

/**
 * Decide what to do with the client's `x-codex-turn-state` echo for the
 * account about to serve this request. The blob is minted per account by the
 * upstream; replaying another account's blob after failover is a proxy-only
 * contradiction, so a known cross-account echo is stripped. Same-account or
 * unknown provenance passes through unchanged (strip only, never inject).
 * Independent of the fingerprint-convergence mode — account consistency also
 * applies to explicit `off` / passthrough.
 */
export function resolveCodexTurnStateEcho(
  clientHeaders?: Headers | Record<string, unknown> | null,
  accountKey?: string | null
): string | null {
  const value = readCodexTurnStateHeader(clientHeaders);
  if (!value) return null;
  const sessionId = getCodexClientSessionId(clientHeaders);
  if (sessionId && isCrossAccountCodexTurnState(sessionId, accountKey)) return null;
  return value;
}

/** Build the outbound identity for one request; null when the mode is off. */
export function createCodexClientIdentity(
  clientSessionId: string | null,
  providerSpecificData?: Record<string, unknown> | null,
  options: CodexIdentityOptions = {}
): CodexClientIdentity | null {
  const isOAuth = options.isOAuth ?? true;
  const mode = isOAuth
    ? (options.mode ?? getCodexFingerprintMode(providerSpecificData, isOAuth))
    : "off";
  if (mode === "off") return null;

  const identity: CodexClientIdentity = {
    mode,
    installationId: getCodexInstallationId(providerSpecificData, options.accountKey),
    sessionId: "",
    threadId: "",
    turnId: "",
    windowId: "",
    turnStartedAtUnixMs: Date.now(),
  };
  if (mode === "device") return identity;

  const sessionId = getCodexConvergedSessionId(providerSpecificData, options.accountKey);
  const threadId =
    (mode === "session" &&
      getCodexConvergedThreadId(clientSessionId, providerSpecificData, options.accountKey)) ||
    sessionId;
  return { ...identity, sessionId, threadId, turnId: randomUUID(), windowId: `${threadId}:0` };
}

function isCompactRequestEndpoint(path: unknown): boolean {
  if (typeof path !== "string") return false;
  const normalized = path.trim().toLowerCase().replace(/\\/g, "/");
  return normalized === "/compact" || /(?:^|\/)responses\/compact(?:\/|$)/.test(normalized);
}

const CODEX_IDENTITY_HEADER_NAMES = [
  "session-id",
  "session_id",
  "thread-id",
  "thread_id",
  "x-client-request-id",
  "x-codex-installation-id",
  "x-codex-window-id",
  "x-codex-turn-metadata",
] as const;

type CodexCredentialIdentityInput = {
  connectionId?: string;
  requestEndpointPath?: string;
  accessToken?: unknown;
  refreshToken?: unknown;
  providerSpecificData?: Record<string, unknown> | null;
};

export function resolveCodexOriginalIdentityHeaders(input: {
  credentials?: CodexCredentialIdentityInput | null;
  clientHeaders?: Headers | Record<string, unknown> | null;
}): Record<string, string> | null {
  const credentials = input.credentials;
  if (!credentials || isCompactRequestEndpoint(credentials.requestEndpointPath)) return null;
  const providerSpecificData = credentials.providerSpecificData ?? null;
  if (
    !isCodexOAuthCredentials(credentials) ||
    getCodexFingerprintMode(providerSpecificData, true) !== "off"
  ) {
    return null;
  }

  const result: Record<string, string> = {};
  for (const name of CODEX_IDENTITY_HEADER_NAMES) {
    const value = readNamedHeader(input.clientHeaders, name);
    if (value) result[name] = value;
  }
  return Object.keys(result).length > 0 ? result : null;
}

/** One identity for headers, body, nested metadata, and WS payload. Compact skips. */
export function resolveCodexFingerprintIdentity(input: {
  credentials?: CodexCredentialIdentityInput | null;
  clientHeaders?: Headers | Record<string, unknown> | null;
  body?: unknown;
}): CodexClientIdentity | null {
  const credentials = input.credentials;
  if (!credentials || isCompactRequestEndpoint(credentials.requestEndpointPath)) return null;

  const providerSpecificData = credentials.providerSpecificData ?? null;
  const isOAuth = isCodexOAuthCredentials(credentials);
  if (getCodexFingerprintMode(providerSpecificData, isOAuth) === "off") return null;

  return createCodexClientIdentity(
    getCodexClientSessionId(input.clientHeaders),
    providerSpecificData,
    {
      accountKey: credentials.connectionId ?? null,
      isOAuth,
    }
  );
}

export function withCodexFingerprintCredentials<T extends CodexCredentialIdentityInput>(
  credentials: T,
  clientHeaders?: Headers | Record<string, unknown> | null,
  body?: unknown
): T {
  const identity = resolveCodexFingerprintIdentity({ credentials, clientHeaders, body });
  const original = resolveCodexOriginalIdentityHeaders({ credentials, clientHeaders });
  // The turn-state echo guard runs for every Codex request (including compact
  // and explicit-off), unlike the convergence identity above.
  const turnStateEcho = credentials
    ? resolveCodexTurnStateEcho(clientHeaders, credentials.connectionId ?? null)
    : null;
  if (!identity && !original && !turnStateEcho) return credentials;
  return {
    ...credentials,
    providerSpecificData: {
      ...(credentials.providerSpecificData || {}),
      ...(identity ? { codexClientIdentity: identity } : {}),
      ...(original ? { codexOriginalIdentityHeaders: original } : {}),
      ...(turnStateEcho ? { codexTurnStateEcho: turnStateEcho } : {}),
    },
  };
}

/** Write the identity into turn metadata, keeping any other fields the client sent. */
function mergeTurnMetadata(
  raw: unknown,
  identity: CodexClientIdentity,
  includeSessionFields: boolean
): string {
  let existing = asRecord(raw);
  if (typeof raw === "string") {
    try {
      existing = asRecord(JSON.parse(raw));
    } catch {
      existing = null;
    }
  }

  // Without session fields (device mode) unreadable metadata is left as it was.
  if (!includeSessionFields) {
    return existing
      ? JSON.stringify({ ...existing, installation_id: identity.installationId })
      : String(raw);
  }

  return JSON.stringify({
    ...(existing ?? { thread_source: "user", sandbox: "none" }),
    installation_id: identity.installationId,
    session_id: identity.sessionId,
    thread_id: identity.threadId || identity.sessionId,
    turn_id: identity.turnId,
    window_id: identity.windowId,
    turn_started_at_unix_ms: identity.turnStartedAtUnixMs,
  });
}

/** Forward the client's own identity headers (mode off). */
export function applyCodexOriginalIdentityHeaders(
  headers: Record<string, string>,
  original?: Record<string, string> | null
): void {
  if (!original) return;
  for (const name of CODEX_IDENTITY_HEADER_NAMES) {
    if (original[name]) headers[name] = original[name];
  }
}

/** Set the converged identity headers in place. */
export function applyCodexClientIdentityHeaders(
  headers: Record<string, string>,
  identity?: CodexClientIdentity | null
): void {
  if (!identity) return;
  const sendsSession = identity.mode !== "device";
  headers["x-codex-installation-id"] = identity.installationId;

  if (sendsSession) {
    const threadId = identity.threadId || identity.sessionId;
    headers["session-id"] = identity.sessionId;
    headers["session_id"] = identity.sessionId;
    headers["thread-id"] = threadId;
    headers["x-client-request-id"] = threadId;
    headers["x-codex-window-id"] = identity.windowId;
  }

  const metadata = headers["x-codex-turn-metadata"];
  if (sendsSession || metadata) {
    headers["x-codex-turn-metadata"] = mergeTurnMetadata(metadata, identity, sendsSession);
  }
}

/** Mirror the identity into the body's `client_metadata` without mutating the old object. */
export function applyCodexClientMetadata(
  body: Record<string, unknown>,
  identity?: CodexClientIdentity | null
): void {
  if (!identity) return;
  const sendsSession = identity.mode !== "device";
  const metadata: Record<string, unknown> = {
    ...asRecord(body.client_metadata),
    "x-codex-installation-id": identity.installationId,
  };

  if (sendsSession) {
    metadata.session_id = identity.sessionId;
    metadata.thread_id = identity.threadId || identity.sessionId;
    metadata.turn_id = identity.turnId;
    metadata["x-codex-window-id"] = identity.windowId;
  }

  const turnMetadata = metadata["x-codex-turn-metadata"];
  if (turnMetadata) {
    metadata["x-codex-turn-metadata"] = mergeTurnMetadata(turnMetadata, identity, sendsSession);
  }
  body.client_metadata = metadata;
}

/**
 * #3697: detect the Codex CLI as the request *client* (not the routed provider) from
 * request headers, so the model-echo shim can fire regardless of which upstream provider
 * ultimately serves the request (e.g. `codex/gpt-5.5-xhigh` routed through a combo).
 */
export function isCodexOriginatedHeaders(
  headers: Headers | Record<string, unknown> | null | undefined
): boolean {
  const getHeader = (name: string): string => {
    if (headers instanceof Headers) {
      return headers.get(name)?.toLowerCase() ?? "";
    }
    if (headers && typeof headers === "object") {
      for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
        if (key.toLowerCase() === name && typeof value === "string") {
          return value.toLowerCase();
        }
      }
    }
    return "";
  };

  if (getHeader("originator").startsWith("codex")) return true;
  return getHeader("user-agent").startsWith("codex");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Require the native Codex thread/turn binding; prompt text and cache keys are not authority. */
export function hasNativeCodexTurnBinding(body: unknown): boolean {
  const metadata = asRecord(asRecord(body)?.client_metadata);
  const raw = metadata?.["x-codex-turn-metadata"];
  let turn = asRecord(raw);
  if (typeof raw === "string") {
    try {
      turn = asRecord(JSON.parse(raw));
    } catch {
      return false;
    }
  }
  return (
    typeof turn?.thread_id === "string" &&
    turn.thread_id.trim().length > 0 &&
    typeof turn.turn_id === "string" &&
    turn.turn_id.trim().length > 0
  );
}

export function isVerifiedNativeCodexRequest(
  body: unknown,
  headers: Headers | Record<string, unknown> | null | undefined
): boolean {
  return isCodexOriginatedHeaders(headers) && hasNativeCodexTurnBinding(body);
}
