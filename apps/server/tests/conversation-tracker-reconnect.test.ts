import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { afterAll, expect, test } from "bun:test";
import {
  DEFAULT_RECONNECT_MAX_STEPS,
  extractCanonicalTurns,
  findReconnectMatch,
  resolveConversationId,
} from "../open-sse/services/conversationTracker";
import { getConversationTurnIndex, getConversationTurnPage } from "../src/lib/db/agenticConversations";
import { closeDbInstance } from "../src/lib/db/core";

afterAll(() => closeDbInstance({ checkpointMode: null }));

const body = (parts: string[]) => ({ messages: parts.map(content => ({ role: "user", content })) });
const turns = (parts: string[]) => extractCanonicalTurns(body(parts));
const track = (parts: string[], model: string, apiKeyId = "fixture") => resolveConversationId({
  body: body(parts), model, apiKeyId, clientSessionIdHeader: null, correlationId: null,
});

test("a long append verifies each overlapping edge once while charging the original walk budget", async () => {
  const history = Array.from({ length: 600 }, (_, i) => `turn-${i}`);
  const { conversationId } = await track(history, "long");
  const index = getConversationTurnIndex(conversationId);
  const has = index.nodeIds.has.bind(index.nodeIds);
  let checks = 0;
  index.nodeIds.has = id => { checks++; return has(id); };
  const { match, stepsUsed } = findReconnectMatch(turns([...history, "next"]), index);
  expect(match).toEqual({ startIndex: 0, matchEndIndex: history.length, anchorHasChild: false,
    anchorNodeId: getConversationTurnPage(conversationId, { limit: 1 }).nodes[0].id });
  expect(stepsUsed).toBe(DEFAULT_RECONNECT_MAX_STEPS);
  expect(checks).toBe(history.length);
}, 15000);

test("a later occurrence can replace both a miss and a hit for the same parent", async () => {
  const { conversationId } = await track(["a", "b", "c"], "repeated");
  const index = getConversationTurnIndex(conversationId);
  const [a, b, c] = getConversationTurnPage(conversationId).nodes;
  expect(findReconnectMatch(turns(["a", "x", "a", "b", "c", "d"]), index).match)
    .toEqual({ startIndex: 2, matchEndIndex: 5, anchorNodeId: c.id, anchorHasChild: false });
  expect(findReconnectMatch(turns(["a", "b", "a", "x"]), index).match)
    .toEqual({ startIndex: 2, matchEndIndex: 3, anchorNodeId: a.id, anchorHasChild: true });
  const budget = { stepsLeft: 4, stepsUsed: 7 };
  expect(findReconnectMatch(turns(["a", "b", "new"]), index, { budget })).toEqual({
    match: { startIndex: 0, matchEndIndex: 2, anchorNodeId: b.id, anchorHasChild: true }, stepsUsed: 11,
  });
  expect(budget).toEqual({ stepsLeft: 0, stepsUsed: 11 });
  expect(findReconnectMatch(turns(["c"]), index, { budget })).toEqual({ match: null, stepsUsed: 11 });
});

test("retries, windowed appends, edits and key boundaries preserve conversation identity", async () => {
  const history = ["head", "poll", "busy", "poll", "ready"];
  const { conversationId } = await track(history, "window");
  expect((await track(history, "window")).conversationId).toBe(conversationId);
  expect((await track(["summary", "poll", "ready", "done"], "window")).conversationId).toBe(conversationId);
  const edited = await track(["head", "poll", "edited"], "window");
  expect(edited.isNewConversation).toBe(true);
  expect(edited.conversationId).not.toBe(conversationId);
  expect((await track(history, "window", "other-key")).conversationId).not.toBe(conversationId);
  const nodes = getConversationTurnPage(conversationId).nodes;
  expect(nodes).toHaveLength(history.length + 1);
  expect(nodes.at(-1)?.parentId).toBe(nodes.at(-2)?.id);
});
