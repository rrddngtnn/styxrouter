import { expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// Initialize an isolated test DB before opting into real pre-write backups.
// Otherwise the mock also starts the production integrity child and timers.
let initializing = true;
mock.module("@/shared/utils/testProcess", () => ({ isAutomatedTestProcess: () => initializing }));
const { getDbInstance, DB_BACKUPS_DIR } = await import("../src/lib/db/core");
const { deleteProviderConnections } = await import("../src/lib/db/providers/deletion");

test("bulk deletion preserves requested connections inserted while backup is pending", async () => {
  const db = getDbInstance();
  initializing = false;
  db.prepare("INSERT OR REPLACE INTO key_value (namespace, key, value) VALUES (?, ?, ?)")
    .run("databaseSettings", "autoBackupEnabled", "true");
  const insert = db.prepare("INSERT INTO provider_connections (id, provider, auth_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  const now = new Date().toISOString();
  insert.run("bulk-old", "bulk-race", "apikey", now, now);
  const original = db.backup;
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const backupStarted = new Promise<void>(resolve => { started = resolve; });
  db.backup = async destination => { started(); await gate; await original(destination); };
  try {
    const deleting = deleteProviderConnections(["bulk-old", "bulk-new"]);
    await Promise.race([backupStarted, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("backup did not start")), 1000))]);
    insert.run("bulk-new", "bulk-race", "apikey", now, now);
    db.prepare("INSERT INTO quota_snapshots (provider, connection_id, window_key) VALUES (?, ?, ?)")
      .run("bulk-race", "bulk-new", "daily");
    release();
    expect(await deleting).toBe(1);
    expect(db.prepare("SELECT id FROM provider_connections WHERE id = ?").get("bulk-old")).toBeFalsy();
    expect(db.prepare("SELECT id FROM provider_connections WHERE id = ?").get("bulk-new")).toBeTruthy();
    expect(db.prepare("SELECT id FROM quota_snapshots WHERE connection_id = ?").get("bulk-new")).toBeTruthy();
    const snapshots = readdirSync(DB_BACKUPS_DIR!).filter(name => name.endsWith("_pre-write.sqlite"));
    expect(snapshots).toHaveLength(1);
    const copy = new Database(join(DB_BACKUPS_DIR!, snapshots[0]), { readonly: true });
    try {
      expect(copy.query("SELECT id FROM provider_connections WHERE provider = 'bulk-race' ORDER BY id").all())
        .toEqual([{ id: "bulk-new" }, { id: "bulk-old" }]);
    } finally { copy.close(); }
  } finally { release(); db.backup = original; }
});
