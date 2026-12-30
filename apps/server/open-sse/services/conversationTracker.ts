/**
 * Conversation Tracker — assigns a stable conversation id across separate
 * HTTP requests that are turns of the same multi-turn agentic conversation.
 *
 * Clients resend the full growing message/input history on every turn (no
 * server-side state dependency). Continuation is detected with a per-turn
 * hash chain (each turn's id = sha256(parentId, role, sha256(text)), the
 * same idea as a git commit graph): a new request's turns are walked from
 * the start against the candidate conversation's existing chain, matching as
 * far as they agree. Real agentic-CLI traffic (OpenClaw and similar) often
 * edits or duplicates a turn mid-history to keep provider-side prompt caches
 * warm — e.g. request 1 has turns `a b c … h i`, request 2 has
 * `a b c′ … h i′ i j k`. A whole-history hash (the original approach) breaks
 * on any such edit and never reconnects.
 *
 * Every StyxRouter conversation is a single straight line — it never forks.
 * When a turn diverges from what's already on file (`c` became `c'`), that
 * diverging history becomes its OWN independent conversation, with its own
 * id, built fresh from this request's full turn list — not a branch grafted
 * onto the old chain (2026-08-06 redesign; the branching model's real
 * traffic accumulated dozens of edits per session, and indenting one more
 * tree level per edit eventually left no room to show content at all).
 * `a b c d` and `a b c' d'` end up as two distinct conversations, sharing no
 * further storage after the point they diverge — simpler to store, query,
 * and render than a tree, and it matches how the data is actually used: a
 * "conversation" here is one continuous transcript, not a version-control
 * graph. This is a new, persisted mechanism — separate from
 * `sessionManager.ts`'s `generateSessionId()` (in-memory, routing/latency
 * only) even though it uses the same sha256-fingerprint style.
 *
 * @see Issue: X-ConversationId / agentic conversation tracking
 */

import { runDatabaseJob } from "../../src/lib/db/databaseJobs.ts";
import type { ConversationTurnIndex } from "../../src/lib/db/conversationQueries.ts";
import {
  conversationDigest, DEFAULT_RECONNECT_MAX_STEPS, matchHashes,
  type ConversationJob, type ConversationRole, type FindReconnectMatchResult, type ReconnectWalkBudget,
} from "./conversationChain.ts";

export { DEFAULT_RECONNECT_MAX_STEPS };
export type { FindReconnectMatchResult, ReconnectMatch, ReconnectWalkBudget } from "./conversationChain.ts";

type JsonRecord = Record<string, unknown>;

interface CanonicalTurn {
  role: ConversationRole;
  text: string;
  /** 'text' | 'tool_use' | 'tool_result' — carried through to
   * conversation_turn_nodes so the tree view (and any other consumer) can
   * build the exact NormalizedBlock (src/mitm/inspector/types.ts) the
   * request-detail panel already builds from buildRequestTurns/
   * buildResponseTurns, rendering tool calls/results through the same
   * ChatBubble/MessageContent/ToolCallBlock/ToolResultBlock components
   * everywhere instead of a parallel tree-only implementation. */
  blockKind: "text" | "tool_use" | "tool_result";
  /** Set only when blockKind === "tool_use". */
  toolName: string | null;
}

export interface ResolveConversationIdInput {
  body: JsonRecord | null | undefined;
  model: string | null;
  apiKeyId: string | null;
  /** Raw `x-styx-session-id` header value, if the client supplied one. */
  clientSessionIdHeader: string | null;
  /**
   * call_logs.correlation_id for this request (109_call_logs_correlation_id)
   * — generated earlier in the request lifecycle, well before this request's
   * own call_logs row/id exists, so it's the only stable identifier
   * available here to tag new turn nodes with. The tree API route
   * (src/app/api/conversations/[id]/tree/route.ts) joins through it to
   * resolve a navigable call_logs.id.
   */
  correlationId: string | null;
}

export interface ResolveConversationIdResult {
  conversationId: string;
  isNewConversation: boolean;
}

// ── Canonicalization ─────────────────────────────────────────────────────

function normalizeRole(raw: unknown): CanonicalTurn["role"] {
  if (raw === "system" || raw === "user" || raw === "assistant" || raw === "tool") return raw;
  if (raw === "developer") return "system";
  if (raw === "model") return "assistant";
  if (raw === "function") return "tool";
  return "user";
}

/**
 * Extract human-readable text from an OpenAI/Anthropic/Responses-API
 * `content` value. Chat Completions sends a plain string; Responses API and
 * Anthropic send an array of typed blocks (`{type:"text"|"input_text"|
 * "output_text", text}`, `tool_use`, `tool_result`, ...) — collapsing that
 * array to its text (rather than `JSON.stringify`-ing the whole thing) is
 * what feeds both the turn-hash-chain (so the same underlying text chains
 * identically regardless of which block-array shape a client used to send
 * it) and `text_preview`, which the /dashboard/conversations tree view
 * renders directly as markdown — a raw JSON blob there was a real bug, not a
 * cosmetic one.
 */
function stringifyContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (content == null) return "";
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
        continue;
      }
      const block = item && typeof item === "object" ? (item as JsonRecord) : null;
      if (!block) continue;
      const type = block.type;
      if (
        (type === "text" || type === "input_text" || type === "output_text") &&
        typeof block.text === "string"
      ) {
        parts.push(block.text);
      } else if (type === "tool_use" || type === "function_call") {
        const name = typeof block.name === "string" ? block.name : "";
        parts.push(`[tool_use ${name}]`);
      } else if (type === "tool_result" || type === "function_call_output") {
        parts.push(stringifyContent(block.content ?? block.output ?? ""));
      } else if (typeof block.text === "string") {
        parts.push(block.text);
      }
    }
    return parts.join("\n");
  }
  try {
    return JSON.stringify(content);
  } catch {
    return "";
  }
}

/**
 * Flatten a Chat Completions `messages[]` array or a Responses API `input`
 * (array, bare string, or single message-shaped object) into a stable,
 * format-agnostic turn list. Ignores ids/tool_call_ids/metadata entirely —
 * only role + a string projection of content survive, since those are the
 * only fields that stay stable across a client's own re-encoding of history.
 */
export function extractCanonicalTurns(body: JsonRecord | null | undefined): CanonicalTurn[] {
  if (!body || typeof body !== "object") return [];

  let raw: unknown[];
  if (Array.isArray(body.messages)) {
    raw = body.messages;
  } else if (Array.isArray(body.input)) {
    raw = body.input;
  } else if (typeof body.input === "string") {
    raw = [{ role: "user", content: body.input }];
  } else if (body.input && typeof body.input === "object") {
    raw = [body.input];
  } else {
    raw = [];
  }

  const turns: CanonicalTurn[] = [];
  for (const item of raw) {
    const rec = item && typeof item === "object" ? (item as JsonRecord) : {};
    // Responses API function_call/function_call_output items have no `role`
    // but do carry stable identifying text — fold them in as "tool" turns so
    // tool round-trips still contribute to the continuation signal.
    const role = rec.role
      ? normalizeRole(rec.role)
      : rec.type === "function_call" || rec.type === "function_call_output"
        ? "tool"
        : null;
    if (!role) continue;
    const text = stringifyContent(rec.content ?? rec.text ?? rec.arguments ?? rec.output);
    if (!text) continue;

    // Chat Completions tool-result messages (role: "tool"/"function") and
    // Responses API function_call/function_call_output items are the only
    // two shapes this canonicalizer sees for tool activity — everything
    // else (including plain assistant/user/system text) is "text".
    let blockKind: CanonicalTurn["blockKind"] = "text";
    let toolName: string | null = null;
    if (rec.type === "function_call") {
      blockKind = "tool_use";
      toolName = typeof rec.name === "string" ? rec.name : null;
    } else if (rec.type === "function_call_output") {
      blockKind = "tool_result";
    } else if (rec.role === "tool" || rec.role === "function") {
      blockKind = "tool_result";
      toolName = typeof rec.name === "string" ? rec.name : null;
    }

    turns.push({ role, text, blockKind, toolName });
  }
  return turns;
}

// ── Fingerprint (identity, O(1) regardless of history size) ─────────────

// Persisted content identity. The input is a role + text or a namespace
// made from the key's public row ID, model and tool names, never a bearer key.
function hashHex(text: string): string {
  return conversationDigest().update(text).digest("hex");
}

function extractToolNames(body: JsonRecord | null | undefined): string[] {
  if (!body || !Array.isArray(body.tools)) return [];
  const names: string[] = [];
  for (const tool of body.tools as unknown[]) {
    const rec = tool && typeof tool === "object" ? (tool as JsonRecord) : {};
    const fn = rec.function && typeof rec.function === "object" ? (rec.function as JsonRecord) : {};
    const name =
      typeof rec.name === "string" ? rec.name : typeof fn.name === "string" ? fn.name : "";
    if (name) names.push(name);
  }
  return names.sort();
}

// Deliberately excludes any message text — both the system prompt (real
// coding-agent CLIs like Claude Code/opencode regenerate it every request
// with live context: timestamp, cwd, git status...) AND, discovered live on
// a real StyxRouter deployment running OpenClaw, the first non-system turn
// too: OpenClaw's sliding context window drops/summarizes the EARLIEST
// turns as a session grows, so `firstNonSystemText` never stays stable
// across requests either — anchoring identity to either one mints a brand
// new conversation (or, worse, finds zero fingerprint candidates at all, so
// the turn-chain match in resolveConversationId never even runs) on every
// single turn for exactly this kind of real traffic, even though the actual
// history is a genuine, unbroken continuation. The bucket only needs to be
// small enough to bound candidate lookup — apiKeyId + model + toolNames is
// stable across a whole session and still narrow in practice; actual
// identity is decided by the turn-chain walk (real content overlap), not by
// this bucket, so widening it here cannot cause a false merge on its own.
export function computeFingerprintHash(input: {
  apiKeyId: string | null;
  model: string | null;
  toolNames: string[];
}): string {
  const parts = [input.apiKeyId ?? "", input.model ?? "", input.toolNames.join(",")];
  // NOTE: no connectionId — conversation identity must not depend on which
  // upstream connection this particular turn happened to be routed to.
  return hashHex(parts.join("|"));
}

// ── Turn hash chain (continuation + branch detection) ────────────────────
//
// Each turn gets a stable id chained to its predecessor, the same idea as a
// git commit graph: id = sha256(parentId, role, sha256(text)). A brand-new
// tree's first turn chains off the conversation root id itself (not off
// `null`) so two different, unrelated conversation trees whose first turn
// happens to be byte-identical (e.g. two sessions that both open with "hi")
// never compute the same node id — `conversation_turn_nodes.id` is a global
// primary key, not scoped per conversation_id.
//
// Nodes store identity only (id/parent/content_hash), never the turn's
// actual text/tool-call shape — the dashboard resolves that on demand from
// the call-log pipeline artifact each node's correlation id points at (see
// conversationTurnContent.ts), re-running extractCanonicalTurns over that
// artifact's full, untruncated request body and matching by contentHash.
// Exported so that resolver can compute the same hash for a lookup key.
export function hashTurnContent(turn: CanonicalTurn): string {
  return hashHex(`${turn.role} ${turn.text}`);
}

export interface FindReconnectMatchOptions {
  /** Memoized `hashTurnContent` per chain turn, computed once per request. */
  turnHashes?: string[];
  /** Per-call cap; omit to use a fresh DEFAULT_RECONNECT_MAX_STEPS budget. */
  maxSteps?: number;
  /** Shared budget across several calls (resolveConversationId's candidate loop). */
  budget?: ReconnectWalkBudget;
}

/**
 * Find where `chainTurns` reconnects to an existing chain, trying the
 * leftmost turn first (so a still-fully-present prefix — the common case —
 * matches immediately at the start) and falling back to later turns only
 * when earlier ones aren't found anywhere in the chain. This is what makes
 * continuation detection survive OpenClaw's sliding context window: once
 * the earliest turns are compacted away, turn 0 of a new request is some
 * turn from the MIDDLE of the existing chain, not its start — a start-only
 * walk (checking only whether turn 0 is the chain's own first turn) would
 * find nothing.
 *
 * Real agentic traffic is full of byte-identical repeated turns — a tool
 * polling loop's "Process still running." output, a heartbeat ack, a
 * one-word "ok" — so `byContentHash.get(...)` routinely returns MANY
 * candidate anchors for the same turn (one real conversation observed 28
 * duplicates of a single OpenClaw runtime-context turn). Evaluating only the
 * first candidate (as this used to do) meant returning whichever occurrence
 * SQLite happened to list first — in practice the OLDEST, most stale one —
 * whose recorded next-turn almost never matches the current request, so the
 * walk stalled a few turns in and (worse) that stale anchor already has a
 * DIFFERENT recorded child, tripping `anchorHasChild` and making
 * resolveConversationId treat a genuine continuation as a divergence. Live
 * result: a real conversation minted a brand-new copy of its ENTIRE history
 * on every single request instead of ever reconnecting (2026-08-06). Every
 * candidate anchor for every prefix start is now tried, and the one that
 * verifiably extends furthest into the actual request wins — the only
 * reliable signal of genuine continuation when content repeats.
 *
 * #7847-class stall fix: the (start × anchor × walk) product over a long
 * duplicate-heavy history is bounded by a step budget (`maxSteps` /
 * `DEFAULT_RECONNECT_MAX_STEPS`). Memoize turn hashes across candidates and
 * verified transitions within each candidate. Budget exhaustion returns the
 * best match verified so far (possibly none), never an unverified attachment.
 */
export function findReconnectMatch(
  chainTurns: CanonicalTurn[],
  index: ConversationTurnIndex,
  options: FindReconnectMatchOptions = {}
): FindReconnectMatchResult {
  const turnHashes = options.turnHashes ?? chainTurns.map(hashTurnContent);
  const budget: ReconnectWalkBudget = options.budget ?? {
    stepsLeft: options.maxSteps ?? DEFAULT_RECONNECT_MAX_STEPS,
    stepsUsed: 0,
  };
  return matchHashes(turnHashes, index, budget);
}

// ── Orchestration ─────────────────────────────────────────────────────────

const MAX_STORED_ID_LENGTH = 128;

// Only send identity data across the thread boundary. In particular, do not
// structured-clone (or retain in a queue) multi-megabyte request bodies.
export function prepareConversation(input: ResolveConversationIdInput): ConversationJob {
  // Client override wins outright — deterministic, zero heuristic risk.
  // Same header feature #8249 already reads (chatCore.ts); we don't invent a
  // new prefix so the existing header's contract/format stays unchanged.
  if (input.clientSessionIdHeader && input.clientSessionIdHeader.trim()) {
    return {
      sessionId: input.clientSessionIdHeader.trim().slice(0, MAX_STORED_ID_LENGTH),
      apiKeyId: input.apiKeyId,
    };
  }

  const turns = extractCanonicalTurns(input.body);
  const toolNames = extractToolNames(input.body);
  const fingerprintHash = computeFingerprintHash({
    apiKeyId: input.apiKeyId,
    model: input.model,
    toolNames,
  });

  // The turn CHAIN excludes the system message entirely, same reasoning as
  // extractFirstNonSystemText above: real coding-agent CLIs regenerate the
  // system prompt (timestamp/cwd/git status...) on every single request, so
  // treating it as an ordinary chained turn would make turn-0 (or wherever
  // it sits) fail to match on every request — reintroducing the exact
  // always-new-conversation bug this chain design exists to fix.
  const chainTurns = turns.filter((t) => t.role !== "system");
  // #7847-class stall fix: hash each turn's content exactly once per request
  // and bound the reconnect walk across ALL candidates with one shared budget
  // — previously every (start × anchor × walk-step) re-hashed the turn's full
  // text twice, which on long duplicate-heavy coding-agent histories blocked
  // the pre-routing request path for 10-130 s.
  return {
    fingerprintHash, apiKeyId: input.apiKeyId, correlationId: input.correlationId,
    roles: chainTurns.map(turn => turn.role), turnHashes: chainTurns.map(hashTurnContent),
  };
}

export async function resolveConversationId(
  input: ResolveConversationIdInput
): Promise<ResolveConversationIdResult> {
  // Submit before yielding: preserve arrival order, the caller's transaction
  // and the reset fence. Workers only import the hash-chain implementation.
  return runDatabaseJob({ kind: "conversation", input: prepareConversation(input) });
}
