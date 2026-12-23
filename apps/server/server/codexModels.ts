import { createHash } from "node:crypto";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog.ts";
import {
  defaultBackgroundRefreshScheduler,
  dropCatalogCacheIfStateChanged,
  fingerprintCatalogAuthKey,
} from "../src/app/api/v1/models/catalogCache.ts";
import { ensureQuotaCombosCurrent } from "../src/lib/db/quotaComboGeneration.ts";
import { extractApiKey } from "../src/sse/services/auth.ts";
import { toCodexCatalog } from "./codexCatalog.ts";

const tags = new Map<string, { generation: string; tag: string }>();
const warming = new Set<string>();

// Both routes run behind requireAuth. Only the default picker shape can be
// advertised on /responses, which has no knowledge of custom catalog queries.
export async function codexModels(request: Request): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = "/v1/models";
  const query = url.searchParams;
  if (!query.has("configuredOnly")) query.set("configuredOnly", "true");
  const picker = query.get("configuredOnly") === "true" && !query.get("prefix") && query.get("effort") !== "compact";
  await ensureQuotaCombosCurrent();
  const generation = dropCatalogCacheIfStateChanged();
  const response = await getUnifiedModelsResponse(new Request(url, { headers: request.headers }));
  if (!response.ok) return response;
  const { data } = await response.json() as { data: Parameters<typeof toCodexCatalog>[0] };
  const body = JSON.stringify(toCodexCatalog(data));
  const tag = `"${createHash("sha256").update(body).digest("hex")}"`;
  const key = extractApiKey(request);
  if (picker && key && generation === dropCatalogCacheIfStateChanged()) {
    const id = fingerprintCatalogAuthKey(key);
    tags.delete(id);
    if (tags.size >= 512) tags.delete(tags.keys().next().value!);
    tags.set(id, { generation, tag });
  }
  return new Response(body, { headers: { "Content-Type": "application/json", ETag: tag } });
}

export function codexModelsHint(request: Request): string | undefined {
  try {
    const key = extractApiKey(request);
    if (!key) return;
    const id = fingerprintCatalogAuthKey(key);
    const cached = tags.get(id);
    if (cached && cached.generation === dropCatalogCacheIfStateChanged()) return cached.tag;
    if (warming.has(id) || warming.size >= 16) return;
    // Retain neither the inference body nor its abort signal while warming.
    const catalog = new Request(new URL("/v1/codex/models", request.url), {
      headers: { authorization: `Bearer ${key}` },
    });
    warming.add(id);
    defaultBackgroundRefreshScheduler(async () => {
      try {
        await codexModels(catalog);
      } finally {
        warming.delete(id);
      }
    });
  } catch {
    // Discovery is optional; a revision read failure must not fail inference.
  }
}
