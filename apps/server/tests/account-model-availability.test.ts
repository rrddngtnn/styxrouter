import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { createProviderModelsApi } from "../server/providerModels";
import { createProviderConnection, createProviderNode, updateProviderConnection } from "../src/lib/db/providers";
import { replaceSyncedAvailableModelsForConnection } from "../src/lib/db/models";

test("account model availability reports cached catalog facts and local reasons without discovery", async () => {
  const node = await createProviderNode({
    type: "openai-compatible", name: "Availability fixture", prefix: "availability", apiType: "chat",
    baseUrl: "https://availability.example.invalid/v1",
  } as any) as any;
  const account = await createProviderConnection({
    provider: node.id, authType: "apikey", apiKey: "fixture-only", name: "Fixture account", isActive: true,
    providerSpecificData: { modelCatalogSyncedAt: "2026-12-26T00:00:00.000Z" },
  } as any) as any;
  await replaceSyncedAvailableModelsForConnection(node.id, account.id, [
    { id: "fixture-model", name: "Fixture model" },
  ]);
  const api = createProviderModelsApi();

  const initial = await api.request(`/providers/${node.id}/model-availability?connectionId=${account.id}&model=fixture-model`);
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    syncedAt: "2026-12-26T00:00:00.000Z", advertisedCount: 1, advertised: true, reason: null,
  });

  await updateProviderConnection(account.id, { providerSpecificData: { excludedModels: ["fixture-model"], modelCatalogSyncedAt: "2026-12-26T00:00:00.000Z" } });
  const excluded = await api.request(`/providers/${node.id}/model-availability?connectionId=${account.id}&model=fixture-model`);
  expect((await excluded.json()).reason).toBe("excluded");

  await updateProviderConnection(account.id, { isActive: false });
  const disabled = await api.request(`/providers/${node.id}/model-availability?connectionId=${account.id}`);
  expect((await disabled.json()).reason).toBe("disabled");
});
