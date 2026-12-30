import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { parentPort } from "node:worker_threads";
import { createBunSqliteAdapter, type BunSqliteDatabaseLike } from "./adapters/bunSqliteAdapter.ts";
import { createNodeSqliteAdapterFromDatabase, type NodeSqliteDatabaseLike } from "./adapters/nodeSqliteShared.ts";
import { runtimeRequire } from "./adapters/runtimeRequire.ts";
import type { SqliteAdapter } from "./adapters/types.ts";
import { executeJob, type JobMessage, type JobReply } from "./jobProtocol.ts";

// Never bootstrap core.ts here: only the host owns setup, migration, recovery
// and timers. Use the *same* native SQLite implementation as the host.
function open({ file, driver }: JobMessage, readOnly: boolean): SqliteAdapter {
  if (!isAbsolute(file) || !statSync(file).isFile()) throw new Error("Missing database");
  if (driver === "bun:sqlite" && process.versions.bun) {
    const { Database } = runtimeRequire(driver) as {
      Database: new (name: string, options: object) => BunSqliteDatabaseLike;
    };
    // Bun 1.4.3 requires an explicit open mode when creation is disabled.
    const options = readOnly ? { readonly: true } : { readwrite: true, create: false };
    return createBunSqliteAdapter(new Database(file, options), file);
  }
  if (driver === "node:sqlite" && !process.versions.bun) {
    const { DatabaseSync } = runtimeRequire(driver) as {
      DatabaseSync: new (name: string, options: object) => NodeSqliteDatabaseLike;
    };
    return createNodeSqliteAdapterFromDatabase(new DatabaseSync(file, { readOnly }), file);
  }
  throw new Error("Unsupported database driver");
}

function run(message: JobMessage) {
  // Close before acknowledging a job. An idle worker must not retain a WAL
  // reader, a page cache, or a handle across a DB reset or journal mode change.
  const readOnly = message.job.kind === "report" || message.job.kind === "daily";
  const db = open(message, readOnly);
  try {
    db.exec("PRAGMA busy_timeout = 2000; PRAGMA cache_size = -8192; PRAGMA temp_store = MEMORY");
    if (readOnly) db.exec("PRAGMA query_only = ON");
    else db.exec("PRAGMA synchronous = NORMAL");
    return executeJob(db, message.job);
  } finally {
    db.close();
  }
}

if (!parentPort) throw new Error("Database worker requires a parent");
const port = parentPort;
port.on("message", (message: JobMessage) => {
  let reply: JobReply;
  try {
    reply = { id: message.id, ok: true, result: run(message) };
  } catch {
    // Do not send raw SQLite errors, paths, SQL or bound values to clients.
    reply = { id: message.id, ok: false };
  }
  port.postMessage(reply);
});
