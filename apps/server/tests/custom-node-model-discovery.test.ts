import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { createModelSyncApi } from "../server/modelSync";
import { createProviderModelsApi } from "../server/providerModels";
import { createAdminApi } from "../server/admin";
import { createProviderConnection, createProviderNode, updateProviderNode } from "../src/lib/db/providers";
import { getSyncedAvailableModelsByConnection } from "../src/lib/db/models";
import { createApiKey } from "../src/lib/db/apiKeys";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog";

test("custom OpenAI-compatible node discovers models, maps rich capabilities, surfaces in /v1/models, and retains last-good on upstream failure", async () => {
  const node: any = await createProviderNode({
    type: "openai-compatible",
    name: "Custom Gateway",
    prefix: "customgw",
    apiType: "chat",
    baseUrl: "https://gateway.example.invalid/v1",
  } as any);

  const conn: any = await createProviderConnection({
    provider: node.id,
    authType: "apikey",
    apiKey: "sk-custom-node-fixture-secret",
    name: "Gateway-1",
    isActive: true,
    providerSpecificData: {
      prefix: "customgw",
      apiType: "chat",
      baseUrl: "https://gateway.example.invalid/v1",
    },
  } as any);

  const adminApp = createAdminApi();
  const connRes = await adminApp.request("/connections");
  expect(connRes.status).toBe(200);
  const listed = ((await connRes.json()) as any).connections.find((c: any) => c.id === conn.id);
  expect(listed?.modelDiscoveryEligible).toBe(true);

  const providerModelsApp = createProviderModelsApi();
  const beforeRes = await providerModelsApp.request(`/providers/${node.id}/models`);
  expect(beforeRes.status).toBe(200);
  const beforeJson: any = await beforeRes.json();
  expect(beforeJson.modelDiscovery).toBe("supported");
  expect(beforeJson.models).toEqual([]);

  let failUpstream = false;
  let malformedUpstream = false;
  let calls = 0;

  const syncApp = createModelSyncApi({
    fetch: (async (url, init) => {
      calls++;
      expect(String(url)).toBe("https://gateway.example.invalid/v1/models");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-custom-node-fixture-secret");
      if (failUpstream) return Response.json({ error: "denied" }, { status: 403 });
      if (malformedUpstream) return Response.json({ data: [] });
      return Response.json({
        object: "list",
        data: [
          {
            id: "deepseek-v4.1-flash-1017",
            object: "model",
            capabilities: {
              vision: true,
              tools: true,
              reasoning: true,
              contextWindow: 1_000_000,
              maxOutput: 128_000,
            },
          },
          {
            id: "glm-5.3-flash-variant",
            object: "model",
            context_length: 1_000_000,
            max_completion_tokens: 131_072,
            capabilities: {
              vision: true,
              videoInput: true,
              tools: true,
              reasoning: true,
            },
          },
        ],
      });
    }) as typeof fetch,
  });

  const syncRes = await syncApp.request(`/providers/${conn.id}/sync-models`, { method: "POST" });
  expect(syncRes.status).toBe(200);
  expect(await syncRes.json()).toEqual({ success: true, syncedModels: 2 });

  const stored = (await getSyncedAvailableModelsByConnection(node.id))[conn.id];
  expect(stored?.map((m) => m.id)).toEqual(["deepseek-v4.1-flash-1017", "glm-5.3-flash-variant"]);
  expect(stored?.[0]).toMatchObject({
    id: "deepseek-v4.1-flash-1017",
    inputTokenLimit: 1_000_000,
    outputTokenLimit: 128_000,
    supportsVision: true,
    supportsTools: true,
    supportsThinking: true,
  });
  expect(stored?.[1]).toMatchObject({
    id: "glm-5.3-flash-variant",
    inputTokenLimit: 1_000_000,
    outputTokenLimit: 131_072,
    supportsVision: true,
    supportsVideo: true,
  });

  const afterRes = await providerModelsApp.request(`/providers/${node.id}/models`);
  const afterJson: any = await afterRes.json();
  expect(afterJson.models.map((m: any) => `${m.id}:${m.origin}`)).toEqual([
    "deepseek-v4.1-flash-1017:synced",
    "glm-5.3-flash-variant:synced",
  ]);

  const clientKey = (await createApiKey("custom-node-catalog-client", "test-machine")).key;
  const v1Res = await getUnifiedModelsResponse(
    new Request("http://127.0.0.1/v1/models", {
      headers: { Authorization: `Bearer ${clientKey}` },
    })
  );
  expect(v1Res.status).toBe(200);
  const v1Json: any = await v1Res.json();
  const customIds = v1Json.data
    .map((m: any) => m.id)
    .filter((id: string) => id.startsWith("customgw/"));
  expect(customIds).toEqual([
    "customgw/deepseek-v4.1-flash-1017",
    "customgw/glm-5.3-flash-variant",
  ]);

  // Malformed or denied upstream preserves last-good synced catalog
  malformedUpstream = true;
  expect((await syncApp.request(`/providers/${conn.id}/sync-models`, { method: "POST" })).status).toBe(502);
  malformedUpstream = false;
  failUpstream = true;
  expect((await syncApp.request(`/providers/${conn.id}/sync-models`, { method: "POST" })).status).toBe(502);
  expect(calls).toBe(3);
  expect((await getSyncedAvailableModelsByConnection(node.id))[conn.id]?.map((m) => m.id)).toEqual([
    "deepseek-v4.1-flash-1017",
    "glm-5.3-flash-variant",
  ]);
});

test("custom Anthropic-compatible node sends x-api-key + anthropic-version and honors custom modelsPath", async () => {
  const node: any = await createProviderNode({
    type: "anthropic-compatible",
    name: "Anthropic Proxy",
    prefix: "anthproxy",
    baseUrl: "https://anth-proxy.example.invalid/v1/messages",
    modelsPath: "/v1/models",
    customHeaders: { "X-Custom-Tenant": "tenant-a" },
  } as any);

  const conn: any = await createProviderConnection({
    provider: node.id,
    authType: "apikey",
    apiKey: "sk-ant-fixture-secret",
    name: "Anth-1",
    isActive: true,
  } as any);

  // Also verify live node modelsPath edit is picked up without recreating the connection
  await updateProviderNode(node.id, { modelsPath: "/custom-models" } as any);

  const syncApp = createModelSyncApi({
    fetch: (async (url, init) => {
      expect(String(url)).toBe("https://anth-proxy.example.invalid/v1/custom-models");
      const h = new Headers(init?.headers);
      expect(h.get("x-api-key")).toBe("sk-ant-fixture-secret");
      expect(h.get("anthropic-version")).toBeTruthy();
      expect(h.get("x-custom-tenant")).toBe("tenant-a");
      expect(h.get("authorization")).toBeNull();
      return Response.json({
        data: [
          {
            id: "claude-sonnet-custom",
            type: "model",
            display_name: "Claude Sonnet Custom",
            max_input_tokens: 200_000,
            max_tokens: 64_000,
            capabilities: {
              thinking: { supported: true },
              image_input: { supported: true },
            },
          },
          {
            id: "claude-retired-old",
            type: "model",
            lifecycle: "retired",
          },
        ],
      });
    }) as typeof fetch,
  });

  const res = await syncApp.request(`/providers/${conn.id}/sync-models`, { method: "POST" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ success: true, syncedModels: 1 });

  const stored = (await getSyncedAvailableModelsByConnection(node.id))[conn.id];
  expect(stored).toHaveLength(1);
  expect(stored?.[0]).toMatchObject({
    id: "claude-sonnet-custom",
    name: "Claude Sonnet Custom",
    targetFormat: "claude",
    upstreamProtocol: "anthropic",
    inputTokenLimit: 200_000,
    outputTokenLimit: 64_000,
    supportsThinking: true,
    supportsVision: true,
  });
});
