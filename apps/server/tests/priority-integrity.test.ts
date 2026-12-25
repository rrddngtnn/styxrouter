import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { startTestServer } from "./helpers/start-test-server";
import { stopTestProcess } from "./helpers/stop-test-process";

test("order health and concurrent repair preserve every non-rank field and audit exactly once", async () => {
  const password = "fixture-priority-password";
  const options = { cwd: `${import.meta.dir}/..`, env: { ...process.env, STYX_TEST_MODE: "1", INITIAL_PASSWORD: password,
    JWT_SECRET: "fixture-jwt-secret-01234567890123456789", STORAGE_ENCRYPTION_KEY: "fixture-encryption-key" } };
  const fixture = new URL("./helpers/provider-model-probe-server.ts", import.meta.url);
  const a = await startTestServer(process.execPath, options, fixture);
  let b: typeof a | undefined;
  try {
    b = await startTestServer(process.execPath, options, fixture);
    const login = await fetch(a.base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const path = "/api/providers/openai/order-health";
    const read = async () => (await fetch(a.base + path, { headers: { cookie } })).json() as Promise<any>;
    const repair = (body: unknown, base = a.base, origin = base, session = cookie) => fetch(base + path + "/repair", {
      method: "POST", headers: { cookie: session, origin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await fetch(a.base + path)).status).toBe(401);
    const db = new Database(`${process.env.STYX_DATA_DIR}/storage.sqlite`);
    try {
      const insert = db.query(`INSERT INTO provider_connections
        (id, provider, priority, auth_type, is_active, global_priority, access_token, refresh_token, api_key, provider_specific_data, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 42, 'secret-access', 'secret-refresh', 'secret-key', '{"tags":["secret-tag"]}', '2025', '2026')`);
      [null, -1, 0, 1.5, 2, 2, 99, "secret-invalid"].forEach((rank, i) =>
        insert.run(`c${i}`, "openai", rank, i % 2 ? "oauth" : "apikey", i % 2));
      insert.run("other", "codex", 0, "oauth", 1);
      const snapshot = () => db.query("SELECT * FROM provider_connections ORDER BY id").all() as Record<string, unknown>[];
      const audits = () => db.query("SELECT details FROM audit_log WHERE action='connection.priority.repair' AND target='openai'").all() as { details: string }[];
      const before = snapshot();
      const preview = await read();
      expect(preview).toMatchObject({ healthy: false, total: 8, changes: 8, issues: { nulls: 1, zeros: 1, invalid: 3, duplicates: 1, gaps: 7 } });
      expect(JSON.stringify(preview)).not.toContain("secret");
      expect(preview.preview[0]).toEqual({ id: "c0", from: null, to: 1 });
      expect(preview.preview[7]).toEqual({ id: "c7", from: "invalid", to: 8 });
      db.exec("UPDATE provider_connections SET priority=9223372036854775807 WHERE id='c6'");
      const unsafe = await read();
      expect(unsafe.preview[6]).toEqual({ id: "c6", from: "invalid", to: 7 });
      const inventory = await (await fetch(a.base + "/api/connections", { headers: { cookie } })).json() as any;
      expect(inventory.connections.filter(c => c.provider === "openai").map(c => c.id)).toEqual(preview.preview.map(c => c.id));
      expect(inventory.connections.find(c => c.id === "c6").priority).toBeNull();
      db.exec("UPDATE provider_connections SET priority=99 WHERE id='c6'");
      const body = { order: preview.order, revision: preview.revision };
      expect((await repair(body, a.base, a.base, "")).status).toBe(401);
      expect((await repair(body, a.base, "https://evil.example")).status).toBe(403);
      expect((await repair({ order: body.order })).status).toBe(400);
      expect((await repair({ ...body, priority: 1 })).status).toBe(400);
      expect(snapshot()).toEqual(before);
      db.exec("UPDATE provider_connections SET priority=100 WHERE id='c6'");
      expect((await repair(body)).status).toBe(409);
      db.exec("UPDATE provider_connections SET priority=99 WHERE id='c6'");
      expect(await read()).toEqual(preview);
      db.exec(`CREATE TRIGGER deny_repair BEFORE INSERT ON audit_log WHEN NEW.action='connection.priority.repair'
        BEGIN SELECT RAISE(ABORT,'secret-error'); END`);
      expect(() => db.exec(`INSERT INTO audit_log (timestamp,action,actor,target,resource_type,status)
        VALUES ('2026','connection.priority.repair','admin','openai','admin_api','success')`)).toThrow("secret-error");
      const denied = await repair(body);
      expect(denied.status).toBe(500);
      expect(await denied.text()).not.toContain("secret");
      expect(snapshot()).toEqual(before);
      expect(audits()).toHaveLength(0);
      db.exec("DROP TRIGGER deny_repair");
      const responses = await Promise.all([repair(body), repair(body, b.base)]);
      expect(responses.map(r => r.status)).toEqual([200, 200]);
      const results = await Promise.all(responses.map(r => r.json() as Promise<any>));
      expect(results.map(r => r.changed).sort()).toEqual([false, true]);
      expect(await read()).toMatchObject({ healthy: true, changes: 0, preview: [] });
      expect(await (await repair(body)).json()).toMatchObject({ changed: false });
      expect(snapshot()).toEqual(before.map((row, i) => row.provider === "openai" ? { ...row, priority: i + 1 } : row));
      expect(audits()).toHaveLength(1);
      expect(audits()[0].details).not.toContain("secret");
      const audit = JSON.parse(audits()[0].details);
      expect(audit.before.map((rank: { id: string }) => rank.id)).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
      expect(audit.before[0]).toEqual({ id: "c0", priority: null });
      expect(audit.before[7]).toEqual({ id: "c7", priority: "invalid" });
      expect(audit.after[7]).toEqual({ id: "c7", priority: 8 });
      db.exec("UPDATE provider_connections SET priority=9 WHERE id='c0'");
      expect((await repair(body)).status).toBe(409);
      expect(audits()).toHaveLength(1);
    } finally { db.close(); }
  } finally { if (b) await stopTestProcess(b.proc); await stopTestProcess(a.proc); }
}, 60000);
