import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestServer } from "./helpers/start-test-server";
import { stopTestProcess } from "./helpers/stop-test-process";

test("analytics cache serves hits and invalidates immediately when usage writes occur", async () => {
  const dir = mkdtempSync(join(tmpdir(), "analytics-cache-"));
  let proc: any;
  try {
    const server = await startTestServer(process.execPath, {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        DATA_DIR: dir,
        STYX_TEST_MODE: "1",
        JWT_SECRET: "fixture-jwt-secret-01234567890123456789",
        API_KEY_SECRET: "fixture-api-secret-01234567890123456789",
        INITIAL_PASSWORD: "fixture-password",
      },
    });
    proc = server.proc;

    const login = await fetch(server.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "fixture-password" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];

    const first = await fetch(server.base + "/api/usage/analytics?range=all", { headers: { cookie } });
    expect(first.status).toBe(200);
    expect(first.headers.get("x-styxrouter-analytics-cache")).toBe("miss");
    const firstBody: any = await first.json();
    expect(firstBody.summary.totalRequests).toBe(0);

    const second = await fetch(server.base + "/api/usage/analytics?range=all", { headers: { cookie } });
    expect(second.status).toBe(200);
    expect(second.headers.get("x-styxrouter-analytics-cache")).toBe("hit");

    const db = new Database(join(dir, "storage.sqlite"));
    try {
      db.prepare(
        "INSERT INTO usage_history(timestamp,provider,model,tokens_input,tokens_output,success) VALUES (?,?,?,?,?,?)"
      ).run(new Date().toISOString(), "openai", "gpt-5", 100, 50, 1);
    } finally {
      db.close();
    }

    const third = await fetch(server.base + "/api/usage/analytics?range=all", { headers: { cookie } });
    expect(third.status).toBe(200);
    expect(third.headers.get("x-styxrouter-analytics-cache")).toBe("miss");
    const thirdBody: any = await third.json();
    expect(thirdBody.summary.totalRequests).toBe(1);
    const overview = server.base + "/api/usage/analytics?range=all&view=overview";
    const lite = await fetch(overview, { headers: { cookie } });
    expect(lite.headers.get("cache-control")).toBe("no-store");
    expect(lite.headers.get("server-timing")).toMatch(/^analytics;dur=[\d.]+;desc="miss"$/);
    const body = await lite.json();
    expect(Object.keys(body).sort()).toEqual(["byModel", "dailyTrend", "provider", "range", "summary"]);
    expect(body.dailyTrend).toEqual(thirdBody.dailyTrend);
    expect(body.byModel).toEqual(thirdBody.byModel.slice(0, 6));
    expect(thirdBody.summary).toMatchObject(body.summary);
    expect((await fetch(overview, { headers: { cookie } })).headers.get("x-styxrouter-analytics-cache")).toBe("hit");
    expect((await fetch(overview)).status).toBe(401);
    const diagnostics = await (await fetch(server.base + "/api/process-health/latency", { headers: { cookie } })).json();
    expect(diagnostics.analytics.overview).toMatchObject({ hits: 1, misses: 1 });
    expect(diagnostics.analytics.full).toMatchObject({ hits: 1, misses: 2 });
    expect(diagnostics.databaseWorker).toMatchObject({ completed: 3, failed: 0, queued: 0, running: null });
  } finally {
    if (proc) await stopTestProcess(proc);
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
