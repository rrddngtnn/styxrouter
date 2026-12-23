import { expect, test } from "bun:test";
import { REGISTRY } from "../open-sse/config/providers/index.ts";
import { createProviderConnection } from "../src/lib/db/providers.ts";
import { replaceSyncedAvailableModelsForConnection } from "../src/lib/db/models.ts";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog.ts";
import { getModelInfo } from "../src/sse/services/model.ts";
import { createProviderModelsApi } from "../server/providerModels.ts";
import { toCodexCatalog } from "../server/codexCatalog.ts";

type Row = Record<string, any>;
const list = async (query: string): Promise<Row[]> =>
  ((await (
    await getUnifiedModelsResponse(new Request(`http://localhost/v1/models?configuredOnly=true${query}`))
  ).json()) as { data: Row[] }).data;
const index = (rows: Row[], key = "id") => new Map(rows.map((row) => [row[key], row]));

// docs/model-naming.md, checked for every registry provider rather than a sample.
test("every provider is named identically in expanded, compact, Codex and panel catalogs", async () => {
  // The live OpenRouter list is an external source and would make this test need the network.
  for (const id of new Set(Object.values(REGISTRY).map((entry) => entry.id))) {
    if (id === "openrouter") continue;
    const connection: any = await createProviderConnection({
      provider: id, authType: "apikey", apiKey: "fixture", name: "fixture", isActive: true,
    } as any).catch(() => null);
    if (id !== "codex") continue;
    const efforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
    await replaceSyncedAvailableModelsForConnection("codex", connection.id, [
      { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", supportsThinking: true, supportedThinkingEfforts: efforts },
      { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", supportsThinking: true, supportedThinkingEfforts: efforts },
      { id: "gpt-reserve", name: "gpt-reserve", supportsThinking: true, supportedThinkingEfforts: efforts.slice(0, 5) },
    ]);
  }
  const expandedRows = await list("");
  const expanded = index(expandedRows);
  const compact = index(await list("&effort=compact"));
  const panel = index(((await (await createProviderModelsApi().request("/admin/provider-catalog")).json()) as { data: Row[] }).data);
  const codex = index(toCodexCatalog(expandedRows as any).models, "slug");
  expect(expanded.size).toBeGreaterThan(500);

  const problems: string[] = [];
  for (const [id, row] of expanded) {
    if (row.owned_by === "combo") continue;
    if (!/^[^()]+ \([^()]+\)$/.test(row.name)) problems.push(`format ${id}: ${row.name}`);
    if (/claude-[a-z]+-\d/.test(id) && /Claude \d/.test(row.name)) problems.push(`word order ${id}: ${row.name}`);
    const fixed = row.capabilities?.fixed_effort;
    const base = fixed && id.endsWith(`-${fixed}`) ? expanded.get(id.slice(0, -fixed.length - 1)) : undefined;
    if (base) {
      if (compact.has(id)) problems.push(`alias in compact ${id}`);
      const label = fixed === "xhigh" ? "XHigh" : fixed[0].toUpperCase() + fixed.slice(1);
      if (row.name !== base.name.replace(/ \(/, ` ${label} (`)) problems.push(`alias name ${id}: ${row.name}`);
    }
    if (compact.has(id) && compact.get(id)!.name !== row.name) problems.push(`compact name ${id}`);
    if (panel.has(id) && panel.get(id)!.name !== row.name) problems.push(`panel name ${id}: ${panel.get(id)!.name} | ${row.name}`);
  }
  for (const [id, row] of compact) {
    if (!expanded.has(id)) problems.push(`compact only ${id}`);
    if (row.type === "chat" && codex.get(id)?.visibility !== "list") problems.push(`not in Codex picker ${id}`);
  }
  // The provider page shows the same label next to the stored, editable name.
  for (const provider of new Set(Object.values(REGISTRY).map(entry => entry.id))) {
    const response = await createProviderModelsApi().request(`/providers/${provider}/models`);
    for (const model of ((await response.json()) as { models: Row[] }).models) {
      const served = expanded.get(`${provider}/${model.id}`);
      const base = compact.get(`${provider}/${model.id}`);
      if (base && JSON.stringify(base.capabilities?.effort_tiers) !== JSON.stringify(model.capabilities?.effort_tiers)) {
        problems.push(`tiers ${provider}/${model.id}: ${model.capabilities?.effort_tiers} | ${base.capabilities?.effort_tiers}`);
      }
      if (served && !served.capabilities?.fixed_effort && served.name !== model.displayName) {
        problems.push(`provider page name ${provider}/${model.id}: ${model.displayName} | ${served.name}`);
      }
    }
  }
  expect(problems).toEqual([]);

  for (const model of ["gpt-6.2-sol", "gpt-5.6-sol", "gpt-reserve"]) {
    const row = expanded.get(`codex/${model}`)!;
    expect(row.type).toBe("chat");
    for (const tier of row.capabilities.effort_tiers) {
      expect(expanded.get(`codex/${model}-${tier}`)?.capabilities.fixed_effort).toBe(tier);
      expect(panel.has(`codex/${model}-${tier}`)).toBe(true);
      expect((await getModelInfo(`codex/${model}-${tier}`)).provider).toBe("codex");
    }
  }
  expect(expanded.get("codex/gpt-6.2-sol-ultra")?.name).toBe("GPT-6.2 Sol Ultra (Codex)");
}, 60000);
