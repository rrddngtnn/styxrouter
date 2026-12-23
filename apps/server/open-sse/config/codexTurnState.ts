/**
 * Tracks which account issued the `x-codex-turn-state` blob each client session
 * last received, so that a blob is not echoed to a different account after
 * failover. Records are keyed by the client's session id and held in memory.
 */

const CODEX_TURN_STATE_HEADER = "x-codex-turn-state";

/** Lifetime of a record, counted from its latest write. */
const CODEX_TURN_STATE_TTL_MS = 2 * 60 * 60 * 1000;

/** Writes between full sweeps of expired records; reads also drop what they find expired. */
const CODEX_TURN_STATE_SWEEP_EVERY_WRITES = 256;

type CodexTurnStateOrigin = {
  accountKey: string;
  expiresAt: number;
};

const turnStateOrigins = new Map<string, CodexTurnStateOrigin>();
let turnStateWrites = 0;

function normalizeAccountKey(accountKey: unknown): string | null {
  if (typeof accountKey !== "string") return null;
  const trimmed = accountKey.trim();
  return trimmed || null;
}

/**
 * Read the turn-state blob from a headers bag (Headers instance or a plain
 * record with arbitrary casing). Returns null when absent/blank.
 */
export function readCodexTurnStateHeader(
  headers: Headers | Record<string, unknown> | null | undefined
): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) {
    const value = headers.get(CODEX_TURN_STATE_HEADER);
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }
  if (typeof headers === "object") {
    for (const [key, value] of Object.entries(headers)) {
      if (
        key.toLowerCase() === CODEX_TURN_STATE_HEADER &&
        typeof value === "string" &&
        value.trim()
      ) {
        return value.trim();
      }
    }
  }
  return null;
}

function sweepExpiredTurnStateOrigins(now: number): void {
  for (const [sessionId, origin] of turnStateOrigins) {
    if (origin.expiresAt <= now) turnStateOrigins.delete(sessionId);
  }
}

/** Record that `accountKey` issued the turn state now held by this client session. */
export function noteCodexTurnStateProvenance(
  clientSessionId: string | null | undefined,
  accountKey: unknown,
  nowMs?: number
): void {
  const sessionId = normalizeAccountKey(clientSessionId);
  const issuer = normalizeAccountKey(accountKey);
  if (!sessionId || !issuer) return;

  const now = nowMs ?? Date.now();
  turnStateWrites += 1;
  if (turnStateWrites % CODEX_TURN_STATE_SWEEP_EVERY_WRITES === 0) {
    sweepExpiredTurnStateOrigins(now);
  }
  turnStateOrigins.set(sessionId, { accountKey: issuer, expiresAt: now + CODEX_TURN_STATE_TTL_MS });
}

/** True only when a live record shows that a different account issued the blob. */
export function isCrossAccountCodexTurnState(
  clientSessionId: string | null | undefined,
  accountKey: unknown,
  nowMs?: number
): boolean {
  const sessionId = normalizeAccountKey(clientSessionId);
  const account = normalizeAccountKey(accountKey);
  if (!sessionId || !account) return false;

  const origin = turnStateOrigins.get(sessionId);
  if (!origin) return false;
  if (origin.expiresAt <= (nowMs ?? Date.now())) {
    turnStateOrigins.delete(sessionId);
    return false;
  }
  return origin.accountKey !== account;
}

/** Test hook: forget all provenance records and reset the sweep counter. */
export function __resetCodexTurnStateOriginsForTesting(): void {
  turnStateOrigins.clear();
  turnStateWrites = 0;
}
