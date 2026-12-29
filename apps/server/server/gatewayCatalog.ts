import { ALL_COMBOS_ACCESS_RULE } from "../src/shared/constants/comboAccess.ts";
import { desktopModelEntry } from "../src/shared/utils/desktopRoutes.ts";
import { getApiKeyMetadata, isModelAllowedForKey } from "../src/lib/db/apiKeys.ts";

// Native clients opt into a compact picker. This hint never grants access.
export function usesGatewayCatalog(request: Request): boolean {
  const client = request.headers.get("x-styx-client");
  return client === "antigravity-desktop" || client === "antigravity-cli" || client === "claude-desktop";
}

type ListedModel = {
  id: string;
  type?: string;
  supported_endpoints?: string[];
  owned_by?: string;
  created?: number;
  name?: string;
  context_length?: number;
  max_output_tokens?: number;
  input_modalities?: string[];
};

// Limit the agent picker to chat routes, not embeddings or image generators.
// Keep exact routing IDs (including nested provider paths and named combos).
export function gatewayChatModels(rows: ListedModel[]) {
  const seen = new Set<string>();
  return rows.flatMap(({ id, type, supported_endpoints, owned_by, created, name, context_length, max_output_tokens, input_modalities }) => {
    if ((type && type !== "chat") || typeof id !== "string" || !id.trim() || seen.has(id)) return [];
    if (supported_endpoints?.length && !supported_endpoints.some(e => e === "chat" || e === "responses")) return [];
    seen.add(id);
    return [{ id, object: "model", owned_by, created, name, context_length, max_output_tokens, input_modalities }];
  });
}

// Mounted at GET /v1/models, after Bearer validation and endpoint policy.
// Project after the shared key-scoped cache so other clients keep their original response.
export async function gatewayCatalog(request: Request) {
  const { getUnifiedModelsResponse } = await import("../src/app/api/v1/models/catalog.ts");
  const { hasModelAccessRules, matchesComboAccessRule } = await import("../src/shared/utils/apiKeyPolicy.ts");
  const { extractApiKey } = await import("../src/sse/services/auth.ts");
  const key = extractApiKey(request);
  const scope = key && await getApiKeyMetadata(key);
  if (!scope) return Response.json({ error: { message: "Authentication required" } }, { status: 401 });
  const url = new URL(request.url);
  url.pathname = "/v1/models";
  url.search = "?configuredOnly=true&prefix=canonical&effort=compact";
  const response = await getUnifiedModelsResponse(new Request(url, {
    headers: { authorization: `Bearer ${key}` }, signal: request.signal,
  }));
  if (!response.ok) return response;
  const { data } = await response.json() as { data: ListedModel[] };
  // The shared list accepts permissions on a bare root too. The picker sends
  // full public IDs. Check those without charging request limits per model.
  // Quota-only keys already have a separate, exclusively virtual catalog.
  const quotaOnly = scope.allowedQuotas.length > 0;
  const scoped = !quotaOnly && hasModelAccessRules(scope);
  const checkCombos = !quotaOnly && !scope.allowedCombos.includes(ALL_COMBOS_ACCESS_RULE);
  const models = [];
  for (const row of gatewayChatModels(data)) {
    if (checkCombos && row.owned_by === "combo" && !scope.allowedCombos.some(rule => matchesComboAccessRule(row.id, row.id, rule))) continue;
    if (scoped && !(await isModelAllowedForKey(key, row.id))) continue;
    models.push(row);
  }
  // Project only authorized targets. A malformed catalog row should not
  // prevent discovery of other models.
  const entries = request.headers.get("x-styx-client") === "claude-desktop"
    ? models.flatMap(({ id, name }) => {
        try {
          const entry = desktopModelEntry(id);
          return [{ id: entry.name, type: "model", display_name: entry.labelOverride || name || id }];
        } catch {
          return [];
        }
      })
    : models;
  return Response.json({ object: "list", data: entries }, {
    headers: { "Cache-Control": "private, no-store", Vary: "Authorization, X-Styx-Client" },
  });
}
