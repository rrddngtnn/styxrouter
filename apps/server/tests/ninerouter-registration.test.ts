import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import * as core from "../src/lib/db/core";
import * as services from "../src/lib/services/registry";
import {
  getExecutor, hasSpecializedExecutor, listExecutorAliases, NineRouterExecutor,
} from "../open-sse/executors";

test("9router aliases follow live service exposure and share one lazy executor", async () => {
  const db = new Database(":memory:");
  const getDb = spyOn(core, "getDbInstance").mockReturnValue(db as unknown as ReturnType<typeof core.getDbInstance>);
  const supervisor = spyOn(services, "getSupervisor").mockReturnValue(null);
  const aliases = ["9router", "nr"];
  async function expectUnavailable() {
    for (const alias of aliases) {
      expect(listExecutorAliases()).not.toContain(alias);
      expect(hasSpecializedExecutor(alias)).toBe(false);
      const inactive = getExecutor(alias);
      expect(inactive).not.toBeInstanceOf(NineRouterExecutor);
      const { response } = await inactive.execute({});
      expect(response.status).toBe(503);
      expect(response.headers.get("X-Omni-Fallback-Hint")).toBe("connection_cooldown");
      expect((await response.json()).error.code).toBe("service_not_running");
    }
  }
  try {
    await expectUnavailable();
    let state = "starting";
    supervisor.mockReturnValue({ getStatus: () => ({ state }) } as ReturnType<typeof services.getSupervisor>);
    await expectUnavailable();
    expect(getDb).not.toHaveBeenCalled();
    state = "running";
    await expectUnavailable(); // Missing table must fail closed.
    db.exec("CREATE TABLE version_manager(tool TEXT, provider_expose INTEGER)");
    db.exec("INSERT INTO version_manager VALUES ('9router', 1)");
    const executor = getExecutor("nr");
    expect(executor).toBeInstanceOf(NineRouterExecutor);
    for (const alias of aliases) {
      expect(listExecutorAliases()).toContain(alias);
      expect(hasSpecializedExecutor(alias)).toBe(true);
      expect(getExecutor(alias)).toBe(executor);
    }
    db.exec("UPDATE version_manager SET provider_expose = 0");
    await expectUnavailable();
    db.exec("UPDATE version_manager SET provider_expose = 1");
    state = "stopped";
    await expectUnavailable();
    state = "running";
    expect(getExecutor("9router")).toBe(executor);
  } finally {
    supervisor.mockRestore();
    getDb.mockRestore();
    db.close();
  }
});
