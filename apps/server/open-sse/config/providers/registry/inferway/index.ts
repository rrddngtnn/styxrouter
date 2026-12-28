import { buildOpenAiCompatibleRegistryEntry } from "../../shared.ts";

/** Inferway's OpenAI-compatible inference gateway. */
export const inferwayProvider = buildOpenAiCompatibleRegistryEntry({
  id: "inferway",
  displayName: "Inferway.ai",
  vendor: "inferway",
  category: "chat",
  alias: "inferway",
  baseUrl: "https://api.inferway.ai/v1/chat/completions",
  modelsUrl: "https://api.inferway.ai/v1/models",
  accountModelDiscovery: "openai-chat",
  passthroughModels: true,
  liveCatalogAuthoritative: true,
  models: [],
});
