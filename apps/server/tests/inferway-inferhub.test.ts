import "./helpers/test-secrets";
import { describe, expect, test } from "bun:test";
import { createAdminApi } from "../server/admin";
import { createModelSyncApi } from "../server/modelSync";
import { createProviderModelsApi } from "../server/providerModels";
import { getSyncedAvailableModelsByConnection } from "../src/lib/db/models";
import { DefaultExecutor } from "../open-sse/executors/default";
import { shouldUseNativeOpenAICompatibleResponsesPassthrough } from "../open-sse/handlers/chatCore/passthroughHelpers";
import { resolveExecutionCredentials } from "../open-sse/handlers/chatCore/executionCredentials";
import { resolveChatCoreTargetFormat } from "../open-sse/handlers/chatCore/targetFormat";
import { getProviderById } from "../src/shared/constants/providers.ts";
import { REGISTRY } from "../open-sse/config/providers/index.ts";

for (const [provider, host] of [["inferway", "api.inferway.ai"], ["inferhub", "api.inferhub.dev"]] as const) {
  test(`${provider}: account upsert and catalog replay preserve a single connection and model`, async () => {
    const admin = createAdminApi();
    const apiKey = "synthetic-catalog-credential";
    const save = async (name: string) => {
      const res = await admin.request("/connections", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider, apiKey, name }),
      });
      expect(res.status).toBe(201);
      const saved = await res.json() as { id: string };
      expect(saved).not.toHaveProperty("apiKey");
      return saved.id;
    };
    const id = await save("fixture");
    expect(await save("fixture")).toBe(id);
    expect(await save("renamed")).toBe(id);
    const { connections } = await (await admin.request("/connections")).json() as { connections: { provider: string }[] };
    expect(connections.filter(c => c.provider === provider)).toMatchObject([{ id, modelDiscoveryEligible: true }]);
    const inventory = createProviderModelsApi();
    const panel = () => inventory.request(`/providers/${provider}/models`).then(res => res.json());
    expect(await panel()).toMatchObject({ modelDiscovery: "supported" });
    const model = { id: "vendor/group/Exact.Model", context_length: 65536 };
    let denied = false;
    const app = createModelSyncApi({ fetch: (async (url, init) => {
      expect(String(url)).toBe(`https://${host}/v1/models`);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
      expect(init?.redirect).toBe("error");
      return denied ? new Response(null, { status: 401 }) : Response.json({
        data: [model, model, { id: "video-only", supports_chat_completions: false }],
      });
    }) as typeof fetch });
    const sync = () => app.request(`/providers/${id}/sync-models`, { method: "POST" });
    for (let i = 0; i < 2; i++) expect(await (await sync()).json()).toEqual({ success: true, syncedModels: 1 });
    denied = true;
    expect((await sync()).status).toBe(502);
    expect((await getSyncedAvailableModelsByConnection(provider))[id]).toMatchObject([
      { id: model.id, inputTokenLimit: 65536 },
    ]);
    expect(await panel()).toMatchObject({ models: [{ id: model.id }] });
  });

  test(`${provider}: wire format and authenticated destination agree`, () => {
    const executor = new DefaultExecutor(provider);
    for (const sourceFormat of ["openai-responses", "openai"]) {
      const endpointPath = sourceFormat === "openai" ? "/v1/chat/completions" : "/v1/responses";
      const native = shouldUseNativeOpenAICompatibleResponsesPassthrough({ provider, sourceFormat, endpointPath });
      const model = "vendor/group/Exact.Model";
      const { targetFormat } = resolveChatCoreTargetFormat({
        provider, sourceFormat, resolvedModel: model, nativeOpenAICompatibleResponsesPassthrough: native,
        apiFormat: "chat-completions", customModelTargetFormat: undefined, providerSpecificData: {},
      });
      const credentials = resolveExecutionCredentials({
        provider, endpointPath, targetFormat, nativeCodexPassthrough: false, ccSessionId: null,
        credentials: { apiKey: "synthetic-wire-key" },
      });
      const responses = provider === "inferhub" && sourceFormat === "openai-responses";
      expect(targetFormat).toBe(responses ? "openai-responses" : "openai");
      expect(executor.buildUrl(model, true, 0, credentials)).toBe(`https://${host}/v1/${responses ? "responses" : "chat/completions"}`);
      expect(new Headers(executor.buildHeaders(credentials)).get("authorization")).toBe("Bearer synthetic-wire-key");
    }
  });
}

describe("Inferway provider", () => {
  test("is available in the API-key catalog", () => {
    expect(getProviderById("inferway")).toMatchObject({
      id: "inferway",
      name: "Inferway.ai",
      alias: "inferway",
      passthroughModels: true,
    });
  });

  test("uses the reusable OpenAI-compatible live catalog", () => {
    expect(REGISTRY.inferway).toMatchObject({
      id: "inferway",
      displayName: "Inferway.ai",
      format: "openai",
      executor: "default",
      authType: "apikey",
      authHeader: "bearer",
      baseUrl: "https://api.inferway.ai/v1/chat/completions",
      modelsUrl: "https://api.inferway.ai/v1/models",
      passthroughModels: true,
      liveCatalogAuthoritative: true,
    });
    expect(REGISTRY.inferway.models).toEqual([]);
  });
});

describe("InferHub provider", () => {
  test("is available in the API-key catalog", () => {
    expect(getProviderById("inferhub")).toMatchObject({
      id: "inferhub",
      name: "InferHub",
      alias: "inferhub",
      passthroughModels: true,
    });
  });

  test("uses the reusable OpenAI-compatible live catalog", () => {
    expect(REGISTRY.inferhub).toMatchObject({
      id: "inferhub",
      displayName: "InferHub",
      format: "openai",
      executor: "default",
      authType: "apikey",
      authHeader: "bearer",
      baseUrl: "https://api.inferhub.dev/v1/chat/completions",
      modelsUrl: "https://api.inferhub.dev/v1/models",
      responsesBaseUrl: "https://api.inferhub.dev/v1/responses",
      passthroughModels: true,
      liveCatalogAuthoritative: true,
    });
    expect(REGISTRY.inferhub.models).toEqual([]);
  });
});
