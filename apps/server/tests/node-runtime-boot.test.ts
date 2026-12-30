import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopTestProcess } from "./helpers/stop-test-process";

const serverRoot = join(import.meta.dir, "..");

function findCompatibleNode(): string | null {
  const probe = spawnSync("node", ["-p", "process.versions.node"], { encoding: "utf8" });
  if (probe.status !== 0) return null;
  const [major, minor] = probe.stdout.trim().split(".").map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  // Built-in node:sqlite + --env-file-if-exists require Node >= 22.9.
  if (major > 22 || (major === 22 && minor >= 9)) return "node";
  return null;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not allocate ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

const nodeBin = findCompatibleNode();
let sandbox = "";
let fixturePanel = false;
let proc: ChildProcess | null = null;
let base = "";
let stderr = "";

beforeAll(async () => {
  if (!nodeBin) return;

  const dist = join(serverRoot, "../panel/dist");
  if (!existsSync(dist)) {
    mkdirSync(dist, { recursive: true });
    fixturePanel = true;
    cpSync(join(serverRoot, "../panel/public/brand"), join(dist, "brand"), { recursive: true });
    writeFileSync(join(dist, "index.html"), '<div id="root">synthetic panel shell</div>');
  }

  sandbox = mkdtempSync(join(tmpdir(), "styx-node-boot-"));
  const dataDir = join(sandbox, "data");
  const homeDir = join(sandbox, "home");
  const tmpDir = join(sandbox, "tmp");
  for (const dir of [dataDir, homeDir, tmpDir]) mkdirSync(dir, { recursive: true });

  const port = await getFreePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(nodeBin, ["--env-file-if-exists=.env", "--import", "tsx", "bin/styxrouter.ts"], {
    cwd: serverRoot,
    env: {
      PATH: process.env.PATH ?? "",
      DATA_DIR: dataDir,
      HOME: homeDir,
      TMPDIR: tmpDir,
      PORT: String(port),
      STYX_TEST_MODE: "1",
      STYX_DISABLE_TOKEN_HEALTHCHECK: "1",
      DISABLE_PROVIDER_LIMITS_AUTO_SYNC: "1",
      JWT_SECRET: "node-runtime-test-jwt-secret-0123456789",
      INITIAL_PASSWORD: "node-runtime-test-password-12345",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Node server exited early (${proc.exitCode}): ${stderr}`);
    }
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Node server did not become healthy in time: ${stderr}`);
}, 40_000);

afterAll(async () => {
  await stopTestProcess(proc);
  if (sandbox) rmSync(sandbox, { recursive: true, force: true });
  if (fixturePanel) rmSync(join(serverRoot, "../panel/dist"), { recursive: true, force: true });
});

test.if(Boolean(nodeBin))("Node.js runtime serves health, auth, storage, and panel via bin/styxrouter.ts", async () => {
  const health = await fetch(`${base}/api/health`);
  expect(health.status).toBe(200);
  const healthBody = await health.json() as { ok: boolean; host: string; version: string };
  expect(healthBody.ok).toBe(true);
  expect(healthBody.host).toBe("hono-node");

  expect((await fetch(`${base}/api/settings`)).status).toBe(401);

  const panel = await fetch(`${base}/panel/`);
  expect(panel.status).toBe(200);
  expect(panel.headers.get("content-type")).toContain("text/html");
  expect(await panel.text()).toContain('id="root"');

  const notice = await fetch(`${base}/panel/brand/PROVENANCE.txt`);
  expect(notice.status).toBe(200);
  expect(notice.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(notice.headers.get("cache-control")).toBe("no-store");

  expect((await fetch(`${base}/panel/.env`)).status).toBe(404);
  expect((await fetch(`${base}/panel/brand/MISSING-NOTICE.txt`)).status).toBe(404);

  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "node-runtime-test-password-12345" }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toBeTruthy();

  const overview = () => fetch(`${base}/api/usage/analytics?view=overview&range=7d`, { headers: { Cookie: cookie! } });
  const first = await overview();
  expect(first.status).toBe(200);
  expect(first.headers.get("x-styxrouter-analytics-cache")).toBe("miss");
  await first.json();
  const next = await overview();
  expect(next.status).toBe(200);
  await next.json();

  const runtime = await fetch(`${base}/api/process-health/runtime`, { headers: { Cookie: cookie! } });
  const diagnostics = await runtime.json();
  expect(diagnostics).toMatchObject({
    runtime: "Node.js", runtimeVersion: expect.stringMatching(/^\d+\./),
    sqliteDriver: expect.stringMatching(/^(node:sqlite|better-sqlite3|sql\.js)$/),
    restartCount: null, revision: null,
  });
  if (diagnostics.sqliteDriver === "better-sqlite3" ||
      (diagnostics.sqliteDriver === "node:sqlite" && parseInt(diagnostics.runtimeVersion, 10) >= 24)) {
    expect(next.headers.get("x-styxrouter-analytics-cache")).toBe("hit");
  }
  if (diagnostics.sqliteDriver === "node:sqlite" && parseInt(diagnostics.runtimeVersion, 10) >= 24) {
    const latency = await fetch(`${base}/api/process-health/latency`, { headers: { Cookie: cookie! } });
    expect(latency.status).toBe(200);
    expect((await latency.json()).databaseWorker).toMatchObject({ completed: 1, failed: 0, queued: 0, running: null });
  }

  const storage = await fetch(`${base}/api/storage-health`, {
    headers: { Cookie: cookie! },
  });
  expect(storage.status).toBe(200);
  const storageBody = await storage.json() as { databaseBytes: number | null };
  expect(typeof storageBody.databaseBytes).toBe("number");
  expect(storageBody.databaseBytes!).toBeGreaterThan(0);

  // Graceful SIGTERM shutdown should exit cleanly with status 0.
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Node server did not exit after SIGTERM")), 5000);
    proc!.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    proc!.kill("SIGTERM");
  });
  expect(exitCode).toBe(0);
});
