import type { RegistryEntry } from "../../shared.ts";

/** Inferway's OpenAI-compatible inference gateway. */
export const inferwayProvider: RegistryEntry = {
  id: "inferway",
  displayName: "Inferway.ai",
  vendor: "inferway",
  category: "chat",
  alias: "inferway",
  format: "openai",
  executor: "default",
  baseUrl: "https://api.inferway.ai/v1/chat/completions",
  modelsUrl: "https://api.inferway.ai/v1/models",
  authType: "apikey",
  authHeader: "bearer",
  passthroughModels: true,
  liveCatalogAuthoritative: true,
  models: [],
};
