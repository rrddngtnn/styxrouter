import "./helpers/test-secrets";
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, openSync, writeSync, closeSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPagerCorruption, resetPagerCorruption } from "../src/lib/db/healthCheck";
import { startIntegrityCheck, stopIntegrityCheck } from "../src/lib/db/integrityCheck";

const dir = mkdtempSync(join(tmpdir(), "styx-integrity-"));
afterEach(() => { stopIntegrityCheck(); resetPagerCorruption(); });
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

function fixture(name: string) {
  const file = join(dir, name);
  const db = new Database(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE rows (value TEXT); CREATE INDEX by_value ON rows(value)");
  const insert = db.prepare("INSERT INTO rows VALUES (?)");
  db.transaction(() => { for (let i = 0; i < 5000; i++) insert.run(`${i}`.padStart(200, "x")); })();
  return { file, db };
}

test("a live WAL database passes without blocking the event loop, and checks do not overlap", async () => {
  const { file, db } = fixture("healthy.sqlite");
  const started = performance.now();
  const check = startIntegrityCheck(file);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(await startIntegrityCheck(file)).toBeNull();
  db.exec("INSERT INTO rows VALUES ('written during the check')");
  expect(await check).toBe(true);
  expect(getPagerCorruption()).toBeNull();
  db.close();
});

test("corruption is recorded for the database health report", async () => {
  const { file, db } = fixture("corrupt.sqlite");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  const fd = openSync(file, "r+");
  writeSync(fd, Buffer.alloc(4096 * 20, 0xff), 0, 4096 * 20, 4096 * 40);
  closeSync(fd);
  expect(await startIntegrityCheck(file)).toBe(false);
  expect(getPagerCorruption()?.source).toBe("integrity-check");
});

test("a stopped or impossible check is not reported as corruption", async () => {
  const { file, db } = fixture("stopped.sqlite");
  const check = startIntegrityCheck(file);
  stopIntegrityCheck();
  expect(await check).toBeNull();
  expect(await startIntegrityCheck(join(dir, "missing.sqlite"))).toBeNull();
  expect(getPagerCorruption()).toBeNull();
  db.close();
});

const node = spawnSync("node", ["-e", "require('node:sqlite')"]).status === 0;
test.if(node)("the check also runs on Node's SQLite driver", () => {
  const { file, db } = fixture("node.sqlite");
  const result = spawnSync("node", ["--import", "tsx", "-e", `
    import(${JSON.stringify(join(import.meta.dir, "../src/lib/db/integrityCheck.ts"))})
      .then(m => (m.default ?? m).startIntegrityCheck(process.argv[1])).then(r => console.log("result", r));
    setTimeout(() => {}, 5000).unref(); const t = setInterval(() => {}, 100); setTimeout(() => clearInterval(t), 4000);
  `, file], { cwd: join(import.meta.dir, ".."), encoding: "utf8" });
  expect(result.stdout).toContain("result true");
  db.close();
}, 20_000);
