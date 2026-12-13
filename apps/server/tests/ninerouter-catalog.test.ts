import { expect, spyOn, test } from "bun:test";
import { getDbInstance } from "../src/lib/db/core";
import { createProviderConnection } from "../src/lib/db/providers";
import { addCustomModel } from "../src/lib/db/models";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog";

test("legacy embedded connections stay hidden even if previously exposed", async () => {
  const network = spyOn(globalThis, "fetch").mockImplementation(async () => {
    throw new Error("offline catalog test");
  });
  async function visible() {
    const response = await getUnifiedModelsResponse(new Request("http://localhost/v1/models"));
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { id: string }[] };
    return body.data.some(row => row.id.endsWith("embedded-fixture"));
  }
  try {
    for (const provider of ["9router", "nr"]) {
      await createProviderConnection({ provider, name: "local test", authType: "apikey", isActive: true } as any);
      await addCustomModel(provider, "embedded-fixture", "Embedded fixture", "manual");
    }
    const expose = getDbInstance().prepare("UPDATE version_manager SET provider_expose=? WHERE tool='9router'");
    expose.run(1);
    expect(await visible()).toBe(false);
    expose.run(0);
    expect(await visible()).toBe(false);
  } finally {
    network.mockRestore();
  }
});
