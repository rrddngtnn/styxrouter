import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as core from "../src/lib/db/core";
import { getServiceRow, upsertVersionManagerTool } from "../src/lib/db/versionManager";
import { UPSTREAM_PROXY_PROVIDERS } from "../src/shared/constants/providers/upstream-proxy";
import { registerSupervisor, unregisterSupervisor } from "../src/lib/services/registry";

test("9router retains legacy custom port and exposure across metadata updates", async () => {
  const db = new Database(":memory:");
  const getDb = spyOn(core, "getDbInstance").mockReturnValue(db as unknown as ReturnType<typeof core.getDbInstance>);
  try {
    for (const file of ["017_version_manager_upstream_proxy.sql", "071_services.sql"]) {
      db.exec(readFileSync(new URL(`../src/lib/db/migrations/${file}`, import.meta.url), "utf8"));
    }
    const tool = "9router";
    const defaultPort = UPSTREAM_PROXY_PROVIDERS[tool].defaultPort;
    expect(await getServiceRow(tool)).toMatchObject({ port: defaultPort, status: "not_installed", autoStart: false });
    db.exec("UPDATE version_manager SET port=25001, provider_expose=0 WHERE tool='9router'");
    expect(await upsertVersionManagerTool({ tool, status: "stopped" })).toMatchObject({ port: 25001, providerExpose: false });
    expect((await upsertVersionManagerTool({ tool, port: 25002 })).port).toBe(25002);
    db.exec("DELETE FROM version_manager WHERE tool='9router'");
    expect((await upsertVersionManagerTool({ tool })).port).toBe(defaultPort);
    expect((await upsertVersionManagerTool({ tool: "cliproxyapi" })).port).toBe(8317);
  } finally {
    getDb.mockRestore();
    db.close();
  }
});

test("shutdown hooks follow the first and last registered supervisor", () => {
  const count = () => process.listenerCount("SIGTERM");
  const before = count();
  const fake = { getStatus: () => ({ tool: "test-service" }) } as Parameters<typeof registerSupervisor>[0];
  try {
    registerSupervisor(fake);
    registerSupervisor(fake);
    expect(count()).toBe(before + 1);
  } finally {
    unregisterSupervisor("test-service");
  }
  expect(count()).toBe(before);
});
