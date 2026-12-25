// Database backups for the Hono host. Files use upstream's naming (db_<timestamp>_<reason>.sqlite, in
// <DATA_DIR>/db_backups) so its tooling still sees them, but this module does its own, narrower pruning: only the
// backups it made on a schedule are ever deleted. Anything else in the folder belongs to the operator.
import { Hono } from "hono";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, linkSync, lstatSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DB_BACKUPS_DIR, SQLITE_FILE, getDbInstance } from "../src/lib/db/core.ts";
import { backupHasSpace, backupHeadroomBytes } from "../src/lib/db/backupSpace.ts";
import { tryOpenSync } from "../src/lib/db/adapters/driverFactory.ts";
export { backupHasSpace } from "../src/lib/db/backupSpace.ts";

export type BackupInfo = { id: string; filename: string; createdAt: string; size: number; reason: string };

const NAME = /^db_(.+?)_([^.]+)\.sqlite$/;

/** Newest first. Reads the folder only: nothing is opened, so listing a folder of large snapshots stays cheap. */
export function listBackups(dir: string | null = DB_BACKUPS_DIR): BackupInfo[] {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .map((filename) => ({ filename, m: NAME.exec(filename) }))
    .filter((e): e is { filename: string; m: RegExpExecArray } => e.m !== null)
    .flatMap(({ filename, m }) => {
      try {
        const st = lstatSync(join(dir, filename));
        if (!st.isFile()) return [];
        return [{ id: filename, filename, createdAt: st.mtime.toISOString(), size: st.size, reason: m[2], mtime: st.mtimeMs }];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    })
    .sort((a, b) => b.mtime - a.mtime)
    .map(({ mtime: _m, ...rest }) => rest);
}

/** Delete scheduled backups beyond the newest `keep`; returns the removed file names. */
export function pruneScheduled(dir: string, keep: number): string[] {
  const doomed = listBackups(dir)
    .filter((b) => b.reason === "scheduled")
    .slice(Math.max(1, keep));
  for (const b of doomed) unlinkSync(join(dir, b.filename));
  return doomed.map((b) => b.filename);
}

export type BackupResult = { ok: true; filename: string; size: number } | { ok: false; error: string };

/** Snapshot the live database (SQLite's own online backup, consistent while the router is serving). */
export async function backupNow(reason: "manual" | "scheduled"): Promise<BackupResult> {
  if (!SQLITE_FILE || !DB_BACKUPS_DIR) return { ok: false, error: "Backups are not available in this deployment" };
  mkdirSync(DB_BACKUPS_DIR, { recursive: true, mode: 0o700 });
  // Refuse rather than fill the disk the router also runs on: need the copy plus the same again and some headroom (STYX_BACKUP_MIN_FREE_MB, default 512).
  if (!backupHasSpace(SQLITE_FILE, DB_BACKUPS_DIR, backupHeadroomBytes())) {
    return { ok: false, error: "Not enough free disk space for a backup" };
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stagingDir = mkdtempSync(join(DB_BACKUPS_DIR, ".backup-"));
  const staged = join(stagingDir, "snapshot.sqlite");
  try {
    await getDbInstance().backup(staged);
    chmodSync(staged, 0o600);
    const snapshot = tryOpenSync(staged, { readonly: true });
    if (!snapshot) throw new Error("Cannot validate backup: no native SQLite driver");
    try {
      const rows = snapshot.pragma("integrity_check") as Array<Record<string, unknown>>;
      if (!Array.isArray(rows) || rows.length !== 1 || Object.values(rows[0] ?? {})[0] !== "ok") {
        throw new Error("Backup integrity check failed");
      }
    } finally { snapshot.close(); }
    const size = statSync(staged).size;
    // A random identity prevents reusing a deleted name while another snapshot is in flight.
    // Atomic no-overwrite publication still handles the unlikely collision.
    let filename: string;
    for (;;) {
      filename = `db_${timestamp}-${randomUUID()}_${reason}.sqlite`;
      try { linkSync(staged, join(DB_BACKUPS_DIR, filename)); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    return { ok: true, filename, size };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function createBackupsApi() {
  const api = new Hono();
  api.get("/backups", (c) => c.json({ backups: listBackups() }));
  api.post("/backups", async (c) => {
    const r = await backupNow("manual");
    return r.ok === true ? c.json({ filename: r.filename, size: r.size }, 201) : c.json({ error: r.error }, 507);
  });
  return api;
}

/**
 * Daily scheduled backup. Checks hourly whether the newest scheduled backup is older than the interval, so a restart
 * neither skips a day nor makes an extra copy. STYX_BACKUP_INTERVAL_HOURS=0 turns it off; STYX_BACKUP_KEEP (default 7)
 * is how many scheduled backups are kept.
 */
let scheduledBackupInProgress = false;
let intervalHours: number | null = null;
let lastOutcome: "completed" | "skipped" | "failed" | null = null;

// Observe the installed timer only. Health reads never enumerate backup files.
export function backupSchedulerHealth() {
  return { enabled: intervalHours !== null, intervalHours, running: scheduledBackupInProgress, lastOutcome };
}

export function startBackupScheduler() {
  const hours = Number(process.env.STYX_BACKUP_INTERVAL_HOURS ?? 24);
  if (intervalHours !== null || !Number.isFinite(hours) || hours <= 0 || process.env.STYX_TEST_MODE || !DB_BACKUPS_DIR) return;
  const keep = Math.max(1, Number(process.env.STYX_BACKUP_KEEP ?? 7) || 7);
  const tick = async () => {
    if (scheduledBackupInProgress) return;
    scheduledBackupInProgress = true;
    try {
      const last = listBackups(DB_BACKUPS_DIR).find((b) => b.reason === "scheduled");
      if (last && Date.now() - Date.parse(last.createdAt) < hours * 3_600_000) return;
      const r = await backupNow("scheduled");
      if (r.ok === false) {
        lastOutcome = "skipped";
        return void console.warn(`[BACKUP] skipped: ${r.error}`);
      }
      const gone = pruneScheduled(DB_BACKUPS_DIR, keep);
      lastOutcome = "completed";
      console.log(`[BACKUP] ${r.filename} (${r.size} bytes)${gone.length ? `, pruned ${gone.length} older scheduled` : ""}`);
    } catch (e) {
      lastOutcome = "failed";
      console.error("[BACKUP] failed:", e instanceof Error ? e.message : e);
    } finally {
      scheduledBackupInProgress = false;
    }
  };
  setTimeout(tick, 2 * 60_000).unref?.();
  setInterval(tick, 3_600_000).unref?.();
  intervalHours = hours;
}
