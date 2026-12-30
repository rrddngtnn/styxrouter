import { isAbsolute } from "node:path";
import { Worker, isMainThread } from "node:worker_threads";
import { AsyncResource } from "node:async_hooks";
import type { SqliteAdapter } from "./adapters/types.ts";
import type { DatabaseJob, JobMessage, JobReply, JobResults } from "./jobProtocol.ts";

// Bound both the number of retained HTTP requests and the size of their job
// projections. Never post a backlog to the worker's unbounded message port.
const MAX_JOBS = 16;
const MAX_WEIGHT = 8 * 1024 * 1024;
const DEADLINE_MS = 120_000;
const disabled = process.env.STYX_DB_WORKER === "0";
// A long-lived worker and its event listeners must not retain the first
// request's AsyncLocalStorage context. Promise continuations keep their own.
const workerScope = new AsyncResource("StyxDatabaseWorker");

export class DatabaseBusyError extends Error {
  constructor() { super("Database worker busy"); }
}

export function canUseWorker(db: SqliteAdapter): db is SqliteAdapter & { driver: JobMessage["driver"] } {
  if (disabled || !isMainThread || !db.open || !db.name || !isAbsolute(db.name)) return false;
  if (db.driver !== "node:sqlite" && db.driver !== "bun:sqlite") return false;
  // A second connection cannot see uncommitted data from the calling thread.
  return db.inTransaction === false;
}

function jobWeight(job: DatabaseJob): number {
  if (job.kind === "usage" || job.kind === "callLog") {
    let size = 2048;
    for (const value of Object.values(job.input)) {
      if (typeof value === "string") size += 2 * value.length;
      else if (value != null && typeof value !== "number") throw new TypeError("Invalid history field");
    }
    return size;
  }
  if (job.kind === "conversation") {
    const input = job.input;
    return 512 + 2 * (input.apiKeyId?.length ?? 0) + ("sessionId" in input
      ? 2 * input.sessionId.length
      : 192 * input.turnHashes.length + 2 * (input.correlationId?.length ?? 0));
  }
  const dates = 2 * ((job.input.sinceIso?.length ?? 0) + (job.input.untilIso?.length ?? 0) + job.input.rawCutoffDate.length);
  if (job.kind === "daily") return 512 + dates;
  return 2048 + dates + 2 * ((job.input.provider?.length ?? 0) + job.input.heatmapStart.length) +
    job.input.presets.reduce((sum, p) => sum + 96 + 2 * (p.range.length + (p.sinceIso?.length ?? 0)), 0) +
    job.input.apiKeyIds.reduce((sum, id) => sum + 64 + 2 * id.length, 0);
}

interface Pending {
  message: JobMessage;
  weight: number;
  started: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: JobResults[keyof JobResults]) => void;
  reject: (error: Error) => void;
}

const queue: Pending[] = [];
let active: Pending | undefined;
let worker: Worker | undefined;
let retiring = false;
let nextId = 1;
let weight = 0;
let draining: Promise<void> | undefined;
let resolveDrain: (() => void) | undefined;
const counters = { completed: 0, failed: 0, rejected: 0, lastMs: 0, maxMs: 0, timeouts: 0, inlineWrites: 0, starts: 0 };

export function databaseJobStats() {
  return { ...counters, running: active?.message.job.kind ?? null, queued: queue.length, estimatedBytes: weight };
}

function release(job: Pending, error?: Error) {
  clearTimeout(job.timer);
  weight -= job.weight;
  if (error) {
    counters.failed++;
    job.reject(error);
  }
}

function rejectActive(error: Error) {
  if (active) release(active, error);
  active = undefined;
}

function retire(current: Worker, error?: Error) {
  if (worker !== current || retiring) return;
  if (error) rejectActive(error);
  // A native call can outlive the deadline. Only the exit event proves that
  // the writer is gone. Never retry a job with an ambiguous commit status.
  retiring = true;
  current.ref();
  void current.terminate().catch(() => {});
}

function spawn(): Worker {
  // The worker uses only relative imports with explicit extensions. Don't
  // inherit secrets, arbitrary preloads or CLI flags from the HTTP process.
  const current = new Worker(new URL("./databaseWorker.ts", import.meta.url), {
    env: {}, execArgv: [],
  });
  counters.starts++;
  current.on("message", (reply: JobReply) => {
    if (worker !== current || retiring) return;
    const job = active;
    if (!job || !reply || reply.id !== job.message.id || typeof reply.ok !== "boolean") return fail();
    active = undefined;
    if (reply.ok) {
      release(job);
      counters.completed++;
      counters.lastMs = Math.round(performance.now() - job.started);
      counters.maxMs = Math.max(counters.maxMs, counters.lastMs);
      job.resolve(reply.result);
    } else {
      release(job, new Error("Database job failed"));
    }
    pump();
  });
  const fail = () => retire(current, new Error("Database worker unavailable"));
  current.on("messageerror", fail);
  current.on("error", fail);
  current.on("exit", () => {
    if (worker !== current) return;
    rejectActive(new Error("Database worker exited"));
    worker = undefined;
    retiring = false;
    // The backlog never reached this worker. It is safe to dispatch those
    // jobs once, in order, after the previous worker has completely exited.
    pump();
  });
  return current;
}

function pump() {
  if (active || retiring) return;
  // Timers can be delayed if the host is busy. Don't dispatch a stale write
  // just because a reply was delivered before the deadline timer fired.
  while ((active = queue.shift()) && performance.now() - active.started >= DEADLINE_MS) {
    counters.timeouts++;
    release(active, new DatabaseBusyError());
  }
  if (!active) {
    if (!draining) worker?.unref();
    else if (worker) retire(worker);
    else resolveDrain?.();
    return;
  }
  try {
    worker ??= workerScope.runInAsyncScope(spawn);
    worker.ref();
    worker.postMessage(active.message);
  } catch {
    const error = new Error("Database worker unavailable");
    if (worker) retire(worker, error);
    else {
      rejectActive(error);
      for (const job of queue.splice(0)) release(job, error);
      resolveDrain?.();
    }
  }
}

export function enqueueDatabaseJob(
  db: SqliteAdapter & { driver: JobMessage["driver"] }, job: DatabaseJob
): Promise<JobResults[keyof JobResults]> | null {
  const size = jobWeight(job);
  if (draining || queue.length + Number(!!active) >= MAX_JOBS || weight + size > MAX_WEIGHT) {
    // Only *before* admission: keep recording history if the queue is full.
    // Once a job has been posted, never fall back on ambiguous failures.
    if (!draining && (job.kind === "usage" || job.kind === "callLog")) {
      counters.inlineWrites++;
      return null;
    }
    counters.rejected++;
    return Promise.reject(new DatabaseBusyError());
  }
  return new Promise((resolve, reject) => {
    const message = { file: db.name, driver: db.driver, id: nextId++, job };
    const pending: Pending = {
      message, resolve, reject, weight: size, started: performance.now(),
      timer: setTimeout(() => {
        counters.timeouts++;
        if (active === pending && worker) return retire(worker, new DatabaseBusyError());
        const index = queue.indexOf(pending);
        if (index >= 0) release(queue.splice(index, 1)[0], new DatabaseBusyError());
      }, DEADLINE_MS),
    };
    weight += size;
    queue.push(pending);
    pump();
  });
}

export function assertDatabaseJobsIdle() {
  if (active || queue.length || retiring) throw new DatabaseBusyError();
}

/** Called after HTTP admission stops. Jobs already accepted must settle first. */
export function drainDatabaseJobs(): Promise<void> {
  if (draining) return draining;
  draining = new Promise<void>(resolve => { resolveDrain = resolve; });
  pump();
  return draining;
}
