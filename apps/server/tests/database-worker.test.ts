import "./helpers/require-isolated-runner";
import "./helpers/test-secrets";
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { prepareConversation, resolveConversationId } from "../open-sse/services/conversationTracker";
import { createAgenticConversation, getConversationTurnPage, insertConversationTurnNodes } from "../src/lib/db/agenticConversations";
import { canUseWorker, databaseJobStats, DatabaseBusyError, drainDatabaseJobs } from "../src/lib/db/jobQueue";
import { closeDbInstance, getDbInstance, resetDbInstance } from "../src/lib/db/core";
import { runDatabaseJob } from "../src/lib/db/databaseJobs";
import { executeJob } from "../src/lib/db/jobProtocol";
import { createBunSqliteAdapter } from "../src/lib/db/adapters/bunSqliteAdapter";

const input = (messages: string[], correlationId: string, apiKeyId = "a") => ({
  body: { messages: messages.map(content => ({ role: "user", content })) },
  model: "worker-fixture", clientSessionIdHeader: null, apiKeyId, correlationId,
});
const pinned = (session: string, key = "a") => resolveConversationId({
  ...input([], "pin", key), clientSessionIdHeader: session,
});
const row = (id: string) => getDbInstance().prepare(
  "SELECT api_key_id, turn_count FROM agentic_conversations WHERE id = ?"
).get(id);

afterAll(async () => {
  await drainDatabaseJobs();
  closeDbInstance({ checkpointMode: null });
});

test("a real worker commits appends in arrival order with identity-only input", async () => {
  const first = input(["private message"], "initial");
  const job = prepareConversation({ ...first, body: { ...first.body, apiKey: "private credential" } });
  expect(JSON.stringify(job)).not.toContain("private");
  const before = databaseJobStats().completed;
  const a = resolveConversationId(first);
  const b = resolveConversationId(input(["private message", "tail"], "append"));
  const c = resolveConversationId(input(["private message", "tail"], "retry"));
  expect(databaseJobStats()).toMatchObject({ running: "conversation", queued: 2 });
  expect(() => resetDbInstance()).toThrow(DatabaseBusyError);
  const [root, append, retry] = await Promise.all([a, b, c]);
  const id = root.conversationId;
  expect(root.isNewConversation).toBe(true);
  expect(append).toEqual({ conversationId: id, isNewConversation: false });
  expect(retry).toEqual(append);
  expect(row(id)).toEqual({ api_key_id: "a", turn_count: 3 });
  const { nodes } = getConversationTurnPage(id);
  expect(nodes.map(n => n.lastCorrelationId)).toEqual(["initial", "append"]);
  expect(nodes[1].parentId).toBe(nodes[0].id);
  expect(databaseJobStats()).toMatchObject({ completed: before + 3, estimatedBytes: 0 });
  const other = await resolveConversationId({ ...first, apiKeyId: "b" });
  expect(other.conversationId).not.toBe(id);
  await pinned("scoped");
  expect(await pinned("scoped", "b").catch(e => e.message)).toBe("Database job failed");
  expect(row("scoped")).toEqual({ api_key_id: "a", turn_count: 1 });
  resetDbInstance();
  expect((await resolveConversationId(first)).conversationId).toBe(id);
}, 15000);

test("the worker appends to a persisted v0.5.19 chain without changing its on-disk identity", async () => {
  // Synthetic values produced by the tagged v0.5.19 tracker. Don't use the
  // implementation under test to construct the legacy fingerprint or nodes.
  const id = "conv_fixture_legacy";
  const apiKeyId = "fixture-legacy";
  const fingerprintHash = "695deda2502e87ee998f6c71665d36b24b9ce13f9f70104f87317d3b47bc4389";
  const firstId = "f63621ce9d1bdbd1b91dc71981d7512d56c7cd2b9c7de09a6ab0273fbce931ea";
  createAgenticConversation({ id, apiKeyId, fingerprintHash });
  insertConversationTurnNodes(id, "old", [{ id: firstId, parentId: null, role: "user",
    contentHash: "fb73edfa2c6397ca3ea564915d27565df9ecb47c58993e30ab7e83d040210508" }]);
  const request = input(["prior turn", "next turn"], "new", apiKeyId);
  const result = await resolveConversationId({ ...request, model: "old-model",
    body: { ...request.body, tools: [{ name: "write" }, { function: { name: "read" } }] } });
  expect(result).toEqual({ conversationId: id, isNewConversation: false });
  const { nodes } = getConversationTurnPage(id);
  expect(nodes).toHaveLength(2);
  expect(nodes[1]).toMatchObject({ parentId: firstId, lastCorrelationId: "new",
    id: "2fc87e520ed9d7ae625a222fa350044048feb3bc8fbbc8b3cff987d0330f9ef1" });
});

test("an aborted node write rolls back the root and earlier nodes, without replay or error leakage", async () => {
  const db = getDbInstance();
  const counts = () => db.prepare(`SELECT (SELECT count(*) FROM agentic_conversations) AS roots,
    (SELECT count(*) FROM conversation_turn_nodes) AS nodes`).get();
  const before = counts();
  db.exec(`CREATE TRIGGER fail_tail BEFORE INSERT ON conversation_turn_nodes
    WHEN NEW.parent_id IS NOT NULL BEGIN SELECT RAISE(ABORT, 'private detail'); END`);
  const fixture = input(["rollback root", "rollback tail"], "rollback");
  try {
    expect(await resolveConversationId(fixture).catch(e => e.message)).toBe("Database job failed");
    expect(counts()).toEqual(before);
  } finally { db.exec("DROP TRIGGER fail_tail"); }
  const result = await resolveConversationId(fixture);
  expect(result.isNewConversation).toBe(true);
  expect(getConversationTurnPage(result.conversationId).nodes).toHaveLength(2);
});

test("memory databases and caller transactions stay inline, even on rollback", async () => {
  const memory = createBunSqliteAdapter(new Database(":memory:"), ":memory:");
  try { expect(canUseWorker(memory)).toBe(false); } finally { memory.close(); }
  const db = getDbInstance();
  const before = databaseJobStats().completed;
  let write!: ReturnType<typeof pinned>;
  expect(() => db.transaction(() => {
    write = pinned("uncommitted");
    expect(row("uncommitted")).toMatchObject({ turn_count: 1 });
    throw new Error("outer rollback");
  })()).toThrow("outer rollback");
  await write;
  expect(row("uncommitted")).toBeUndefined();
  expect(databaseJobStats().completed).toBe(before);
});

test("worker reports match the inline snapshot with key, range, provider and preset filters", async () => {
  const db = getDbInstance();
  db.exec(`INSERT INTO usage_history (timestamp, provider, model, api_key_id, tokens_input, tokens_output, success)
    VALUES ('2026-02-02', 'alpha', 'test', 'one', 11, 22, 1), ('2026-02-02', 'alpha', 'test', 'two', 999, 0, 1)`);
  const dates = { sinceIso: "2026-02-01", untilIso: "2026-02-03", rawCutoffDate: "2026-01-01" };
  const report = { kind: "report" as const, input: { ...dates, provider: "ALPHA", overview: false,
    apiKeyIds: ["one"], heatmapStart: dates.sinceIso, presets: [{ range: "all", sinceIso: null }] } };
  const daily = { kind: "daily" as const, input: dates };
  const before = databaseJobStats().completed;
  const result = await runDatabaseJob(report);
  expect(result).toEqual(executeJob(db, report));
  expect(result.summaryRow).toMatchObject({ totalRequests: 1, totalTokens: 33 });
  expect(await runDatabaseJob(daily)).toEqual(executeJob(db, daily));
  expect(databaseJobStats().completed).toBe(before + 2);
});

test("a contended writer leaves HTTP responsive; excess reports get 503; shutdown drains admitted work", async () => {
  process.env.INITIAL_PASSWORD = "worker-fixture-password";
  const { default: config } = await import("../server/styx");
  const server = Bun.serve({ ...config, hostname: "127.0.0.1", port: 0 });
  const base = `http://127.0.0.1:${server.port}`;
  const lock = new Database(getDbInstance().name);
  try {
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.INITIAL_PASSWORD }) });
    expect(login.status).toBe(200);
    const headers = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
    const before = databaseJobStats();
    lock.exec("BEGIN IMMEDIATE");
    const pending = Array.from({ length: 16 }, () => pinned("locked"));
    const done = Promise.all(pending);
    try {
      await new Promise(resolve => setTimeout(resolve, 40));
      const ping = await fetch(`${base}/api/health/ping`);
      expect(ping.status).toBe(200);
      expect(row("locked")).toBeUndefined();
      const latency = await (await fetch(`${base}/api/process-health/latency`, { headers })).json();
      expect(latency.databaseWorker).toMatchObject({ running: "conversation", queued: 15, completed: before.completed });
      for (const path of ["analytics", "requests-by-provider-date"]) {
        const url = `${base}/api/usage/${path}`;
        expect((await fetch(url)).status).toBe(401);
        const response = await fetch(url, { headers });
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe("2");
      }
      const drained = drainDatabaseJobs();
      expect(drainDatabaseJobs()).toBe(drained);
      expect(await pinned("late").catch(e => e)).toBeInstanceOf(DatabaseBusyError);
    } finally {
      lock.exec("ROLLBACK");
      await done;
    }
    await drainDatabaseJobs();
    expect(row("locked")).toMatchObject({ turn_count: 16 });
    expect(row("late")).toBeUndefined();
    expect(databaseJobStats()).toMatchObject({ queued: 0, running: null, estimatedBytes: 0,
      completed: before.completed + 16, rejected: before.rejected + 3 });
  } finally {
    lock.close();
    await server.stop(true);
  }
}, 30000);
