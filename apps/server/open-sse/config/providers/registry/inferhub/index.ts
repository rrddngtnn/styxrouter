import type { RegistryEntry } from "../../shared.ts";

/** InferHub's OpenAI-compatible inference marketplace gateway. */
export const inferhubProvider: RegistryEntry = {
  id: "inferhub",
  displayName: "InferHub",
  vendor: "inferhub",
  category: "chat",
  alias: "inferhub",
  format: "openai",
  executor: "default",
  baseUrl: "https://api.inferhub.dev/v1/chat/completions",
  modelsUrl: "https://api.inferhub.dev/v1/models",
  responsesBaseUrl: "https://api.inferhub.dev/v1/responses",
  authType: "apikey",
  authHeader: "bearer",
  passthroughModels: true,
  liveCatalogAuthoritative: true,
  models: [],
};
