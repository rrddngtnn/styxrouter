import { spawn, type ChildProcess } from "node:child_process";
import { notePagerCorruption } from "./healthCheck";

// quick_check reads the whole file, which takes minutes on a large database. SQLite calls are
// synchronous, so it runs in a child process: unlike a worker thread, that can be killed mid-call.
const CHECK_SCRIPT = `
  const file = process.env.STYX_CHECK_FILE;
  try { require("node:os").setPriority(19); } catch {}
  const sql = "PRAGMA quick_check(1)";
  let row;
  if (process.versions.bun) {
    const { Database } = require("bun:sqlite");
    row = new Database(file, { readonly: true }).query(sql).get();
  } else {
    const { DatabaseSync } = require("node:sqlite");
    row = new DatabaseSync(file, { readOnly: true }).prepare(sql).get();
  }
  process.stdout.write(String(Object.values(row)[0]));
`;

let running: ChildProcess | null = null;

export function stopIntegrityCheck(): void {
  const child = running;
  running = null;
  process.off("exit", stopIntegrityCheck);
  child?.kill("SIGKILL");
}

/** Resolves true/false for a finished check, null when it was stopped or could not run. */
export function startIntegrityCheck(file: string): Promise<boolean | null> {
  if (running) return Promise.resolve(null);
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, ["-e", CHECK_SCRIPT], {
      env: { PATH: process.env.PATH, STYX_CHECK_FILE: file },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    running = child;
    process.once("exit", stopIntegrityCheck);
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { errors = (errors + chunk).slice(-2000); });
    child.unref();

    const finish = (code: number | null, failure = errors) => {
      if (running !== child) return resolve(null);
      running = null;
      process.off("exit", stopIntegrityCheck);
      if (code === 0 && output === "ok") {
        console.log(`[DB] Integrity check passed in ${Math.round((Date.now() - startedAt) / 1000)}s`);
        return resolve(true);
      }
      if (code === 0 || /malformed|not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(failure)) {
        const message = output || "database is malformed";
        notePagerCorruption("integrity-check", new Error(message));
        console.error("[DB] Integrity check found corruption. Restore a backup:", message);
        return resolve(false);
      }
      console.warn("[DB] Integrity check could not run:", failure.trim().split("\n").pop());
      resolve(null);
    };
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });
}
