// Connection-explicit half of conversation tracking. Neither HTTP requests
// nor their text, credentials, or application singletons belong here.
import { createHmac, randomUUID } from "node:crypto";
import {
  advanceConversation,
  createAgenticConversation,
  findAgenticConversationsByFingerprint,
  getConversationTurnIndex,
  insertConversationTurnNodes,
  touchOrCreateExternalConversation,
  type ConversationTurnIndex,
} from "../../src/lib/db/conversationQueries.ts";
import type { SqliteAdapter } from "../../src/lib/db/adapters/types.ts";

export type ConversationRole = "system" | "user" | "assistant" | "tool";
export type ConversationJob =
  | { sessionId: string; apiKeyId: string | null }
  | {
      fingerprintHash: string;
      apiKeyId: string | null;
      correlationId: string | null;
      roles: ConversationRole[];
      turnHashes: string[];
    };

// This public domain label and the separators below are part of the stored
// ID format. Changing them would disconnect existing histories.
export function conversationDigest() {
  return createHmac("sha256", "styx-conversation-fingerprint-v1");
}

function chainNodeIdFromHash(parentId: string, turnHash: string): string {
  return conversationDigest().update(`${parentId} ${turnHash}`).digest("hex");
}

function buildNewNodes(
  roles: ConversationRole[], fromIndex: number, chainAnchor: string, rootId: string, turnHashes: string[]
) {
  const nodes: { id: string; parentId: string | null; role: ConversationRole; contentHash: string }[] = [];
  let parent = chainAnchor;
  for (let i = fromIndex; i < roles.length; i++) {
    const contentHash = turnHashes[i];
    const id = chainNodeIdFromHash(parent, contentHash);
    // The root is a seed, not a real turn.
    nodes.push({ id, parentId: parent === rootId ? null : parent, role: roles[i], contentHash });
    parent = id;
  }
  return nodes;
}

export interface ReconnectMatch {
  /** Prefix turns before this index have been compacted and are not inserted. */
  startIndex: number;
  /** Exclusive end of the matched run. */
  matchEndIndex: number;
  anchorNodeId: string;
  /** A different recorded child means divergence, not a new tail. */
  anchorHasChild: boolean;
}

export interface ReconnectWalkBudget {
  stepsLeft: number;
  stepsUsed: number;
}

export interface FindReconnectMatchResult {
  match: ReconnectMatch | null;
  stepsUsed: number;
}

// Shared across all candidates and duplicate anchors for one request. Reused
// edges cost the same steps so the cutoff and winning anchor stay stable.
export const DEFAULT_RECONNECT_MAX_STEPS = 150_000;

export function matchHashes(
  turnHashes: string[], index: ConversationTurnIndex, budget: ReconnectWalkBudget
): FindReconnectMatchResult {
  let best: ReconnectMatch | null = null;
  // Repeated turns and overlapping suffixes revisit the same edges. Keep the
  // last lookup per parent (including misses) for this candidate only. A
  // different next turn still requires a fresh check against the stored IDs.
  const edges = new Map<string, { hash: string; child: string | null }>();

  for (let s = 0; s < turnHashes.length; s++) {
    if (budget.stepsLeft <= 0) break;
    const anchors = index.byContentHash.get(turnHashes[s]);
    if (!anchors) continue;
    for (const anchorNodeId of anchors) {
      if (budget.stepsLeft <= 0) break;
      // The anchor claim itself costs one step: with no budget left to claim
      // even the hash-bucket anchor, the walker must report no match rather
      // than an unverified one.
      budget.stepsLeft -= 1;
      budget.stepsUsed += 1;
      let parent = anchorNodeId;
      let matchEndIndex = s + 1;
      while (matchEndIndex < turnHashes.length && budget.stepsLeft > 0) {
        budget.stepsLeft -= 1;
        budget.stepsUsed += 1;
        const hash = turnHashes[matchEndIndex];
        let edge = edges.get(parent);
        if (!edge || edge.hash !== hash) {
          const id = chainNodeIdFromHash(parent, hash);
          edge = { hash, child: index.nodeIds.has(id) ? id : null };
          edges.set(parent, edge);
        }
        if (edge.child === null) break;
        parent = edge.child;
        matchEndIndex++;
      }
      const anchorHasChild = index.parentsWithChildren.has(parent);
      // A tie prefers the anchor without a child, so an append cannot be
      // misclassified as a divergence just because of SQLite row order.
      const isBetter =
        !best ||
        matchEndIndex > best.matchEndIndex ||
        (matchEndIndex === best.matchEndIndex && !anchorHasChild && best.anchorHasChild);
      if (isBetter) {
        best = { startIndex: s, matchEndIndex, anchorNodeId: parent, anchorHasChild };
      }
      if (best && best.matchEndIndex === turnHashes.length) {
        return { match: best, stepsUsed: budget.stepsUsed };
      }
    }
  }
  return { match: best, stepsUsed: budget.stepsUsed };
}

export function trackConversation(db: SqliteAdapter, input: ConversationJob) {
  if ("sessionId" in input) {
    touchOrCreateExternalConversation(db, input.sessionId, input);
    return { conversationId: input.sessionId, isNewConversation: false };
  }
  const { roles, turnHashes, fingerprintHash } = input;
  const walkBudget: ReconnectWalkBudget = { stepsLeft: DEFAULT_RECONNECT_MAX_STEPS, stepsUsed: 0 };
  const candidates = findAgenticConversationsByFingerprint(db, fingerprintHash);
  for (const candidate of candidates) {
    if (candidate.apiKeyId !== input.apiKeyId) continue;
    if (walkBudget.stepsLeft <= 0) break;
    const index = getConversationTurnIndex(db, candidate.id);
    if (index.nodeIds.size === 0) continue;

    const { match } = matchHashes(turnHashes, index, walkBudget);
    if (!match) continue;
    if (match.matchEndIndex === turnHashes.length) {
      advanceConversation(db, candidate);
      return { conversationId: candidate.id, isNewConversation: false };
    }
    // Never branch an existing chain. A later candidate may already be
    // the independent conversation created for this edit.
    if (match.anchorHasChild) continue;
    const newNodes = buildNewNodes(roles, match.matchEndIndex, match.anchorNodeId, candidate.id, turnHashes);
    // Do the CPU work before taking SQLite's single writer lock. Commit the
    // metadata and nodes together before acknowledging this operation.
    db.transaction(() => {
      advanceConversation(db, candidate);
      insertConversationTurnNodes(db, candidate.id, input.correlationId, newNodes);
    })();
    return { conversationId: candidate.id, isNewConversation: false };
  }

  const id = `conv_${randomUUID()}`;
  const nodes = buildNewNodes(roles, 0, id, id, turnHashes);
  db.transaction(() => {
    createAgenticConversation(db, { id, apiKeyId: input.apiKeyId, fingerprintHash });
    insertConversationTurnNodes(db, id, input.correlationId, nodes);
  })();
  return { conversationId: id, isNewConversation: true };
}
