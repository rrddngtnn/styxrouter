import { expect, spyOn, test } from "bun:test";
import { getDbInstance } from "../src/lib/db/core";
import { createProviderConnection } from "../src/lib/db/providers";
import { addCustomModel } from "../src/lib/db/models";
import * as services from "../src/lib/services/registry";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog";

test("catalog drops cached embedded models after stop or unpublish", async () => {
  const network = spyOn(globalThis, "fetch").mockImplementation(async () => {
    throw new Error("offline catalog test");
  });
  let state = "stopped";
  const supervisor = spyOn(services, "getSupervisor").mockImplementation((id) =>
    id === "9router" ? { getStatus: () => ({ state }) } as ReturnType<typeof services.getSupervisor> : null
  );
  async function visible() {
    const response = await getUnifiedModelsResponse(new Request("http://localhost/v1/models"));
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { id: string }[] };
    return body.data.some(row => row.id.endsWith("embedded-fixture"));
  }
  try {
    await createProviderConnection({ provider: "9router", name: "local test", authType: "apikey", isActive: true } as any);
    await addCustomModel("9router", "embedded-fixture", "Embedded fixture", "manual");
    const expose = getDbInstance().prepare("UPDATE version_manager SET provider_expose=? WHERE tool='9router'");
    expose.run(1);
    expect(await visible()).toBe(false);
    state = "running";
    expect(await visible()).toBe(true);
    expose.run(0);
    expect(await visible()).toBe(false);
    expose.run(1);
    expect(await visible()).toBe(true);
    state = "stopped";
    expect(await visible()).toBe(false);
  } finally {
    supervisor.mockRestore();
    network.mockRestore();
  }
});
