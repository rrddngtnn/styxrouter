import { describe, expect, test } from "bun:test";
import { getProviderById } from "../src/shared/constants/providers.ts";
import { REGISTRY } from "../open-sse/config/providers/index.ts";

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
