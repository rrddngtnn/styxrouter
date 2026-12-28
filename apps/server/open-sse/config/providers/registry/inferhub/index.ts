import { buildOpenAiCompatibleRegistryEntry } from "../../shared.ts";

/** InferHub's OpenAI-compatible inference marketplace gateway. */
export const inferhubProvider = buildOpenAiCompatibleRegistryEntry({
  id: "inferhub",
  displayName: "InferHub",
  vendor: "inferhub",
  category: "chat",
  alias: "inferhub",
  baseUrl: "https://api.inferhub.dev/v1/chat/completions",
  modelsUrl: "https://api.inferhub.dev/v1/models",
  responsesBaseUrl: "https://api.inferhub.dev/v1/responses",
  accountModelDiscovery: "openai-chat",
  passthroughModels: true,
  liveCatalogAuthoritative: true,
  models: [],
});
