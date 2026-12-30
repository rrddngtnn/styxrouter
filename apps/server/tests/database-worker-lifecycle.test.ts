import "./helpers/require-isolated-runner";
import "./helpers/test-secrets";
import { afterAll, expect, spyOn, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { getDbInstance, closeDbInstance } from "../src/lib/db/core";
import { databaseJobStats, drainDatabaseJobs, DatabaseBusyError } from "../src/lib/db/jobQueue";
import { runDatabaseJob } from "../src/lib/db/databaseJobs";
import type { JobMessage } from "../src/lib/db/jobProtocol";

const pin = (sessionId: string) => runDatabaseJob({ kind: "conversation", input: { sessionId, apiKeyId: "fixture" } });
const count = (sessionId: string) => getDbInstance().prepare(
  "SELECT turn_count FROM agentic_conversations WHERE id = ?"
).get(sessionId);

afterAll(async () => {
  await drainDatabaseJobs();
  closeDbInstance({ checkpointMode: null });
});

test("an oversized projection is refused before spawning a worker", async () => {
  const error = await runDatabaseJob({ kind: "daily", input: {
    sinceIso: "x".repeat(4 * 1024 * 1024), untilIso: null, rawCutoffDate: "2026-01-01",
  } }).catch(e => e);
  expect(error).toBeInstanceOf(DatabaseBusyError);
  expect(databaseJobStats()).toMatchObject({ estimatedBytes: 0, starts: 0, running: null, rejected: 1 });
});

test("lost acknowledgement does not replay a committed write; waiting work resumes on a new thread", async () => {
  const post = Worker.prototype.postMessage;
  const intercept = spyOn(Worker.prototype, "postMessage").mockImplementationOnce(function(this: Worker, message: JobMessage) {
    // The actual worker closes the connection and posts its result. Simulate
    // losing that reply, then crashing before the parent sees the commit.
    this.removeAllListeners("message");
    this.once("message", () => { void this.terminate(); });
    post.call(this, message);
  });
  try {
    const first = pin("ambiguous").catch(e => e.message);
    const second = pin("queued");
    expect(await first).toBe("Database worker exited");
    expect((await second).conversationId).toBe("queued");
    expect(count("ambiguous")).toEqual({ turn_count: 1 });
    expect(count("queued")).toEqual({ turn_count: 1 });
    expect(databaseJobStats()).toMatchObject({ starts: 2, failed: 1, completed: 1, estimatedBytes: 0 });
  } finally { intercept.mockRestore(); }
}, 15000);

test("an expired job retires its thread; a late reply cannot satisfy a newer job", async () => {
  const before = databaseJobStats();
  const timeout = globalThis.setTimeout;
  let expire!: () => void;
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number) => {
    if (ms === 120_000) expire = fn;
    return timeout(fn, ms);
  }) as typeof setTimeout);
  let expired: Promise<unknown>;
  try {
    expired = pin("expired").catch(e => e);
    expire();
  } finally { timer.mockRestore(); }
  expect(await expired).toBeInstanceOf(DatabaseBusyError);
  await pin("recovered");
  expect(count("recovered")).toEqual({ turn_count: 1 });
  expect([undefined, 1]).toContain((count("expired") as any)?.turn_count);
  expect(databaseJobStats()).toMatchObject({ starts: before.starts + 1, timeouts: before.timeouts + 1,
    failed: before.failed + 1, completed: before.completed + 1, estimatedBytes: 0 });
}, 15000);

test("the startup opt-out uses the caller's file connection without dispatch", () => {
  const result = Bun.spawnSync([process.execPath, "--no-env-file", "-e", `
    import { resolveConversationId } from './open-sse/services/conversationTracker.ts';
    import { databaseJobStats } from './src/lib/db/jobQueue.ts';
    import { getDbInstance, closeDbInstance } from './src/lib/db/core.ts';
    const write = resolveConversationId({clientSessionIdHeader:'inline',apiKeyId:'fixture'});
    const row = getDbInstance().prepare("SELECT turn_count FROM agentic_conversations WHERE id='inline'").get();
    await write;
    if (row?.turn_count !== 1 || databaseJobStats().starts !== 0) throw new Error('Expected inline write');
    closeDbInstance();
  `], { env: { ...process.env, STYX_DB_WORKER: "0", DATA_DIR: process.env.TMPDIR + "/inline" },
    stdout: "ignore", stderr: "pipe", timeout: 10000 });
  expect(result.exitCode).toBe(0);
}, 15000);
