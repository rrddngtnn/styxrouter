import { expect, test } from "bun:test";
import { REGISTRY } from "../open-sse/config/providers/index.ts";
import { createProviderConnection } from "../src/lib/db/providers.ts";
import { replaceSyncedAvailableModelsForConnection } from "../src/lib/db/models.ts";
import { getUnifiedModelsResponse } from "../src/app/api/v1/models/catalog.ts";
import { getModelInfoForRouting } from "./helpers/claude-effort-routing.ts";
import { applyClaudeEffortVariant } from "../open-sse/handlers/chatCore/claudeEffortVariant.ts";
import { openaiToClaudeRequest } from "../open-sse/translator/request/openai-to-claude.ts";
import { normalizeResponsesReasoningEffort } from "../open-sse/translator/request/openai-responses/helpers.ts";
import { normalizeClaudeHaikuConstraints } from "../open-sse/services/claudeHaikuConstraints.ts";

type Row = Record<string, any>;
// Ids an account reports after Fetch Models, several of them newer than the static registry.
const SYNCED = [
  "claude-sonnet-5-6", "claude-opus-5-6", "claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5",
  "claude-sonnet-4-6", "claude-opus-4-6", "claude-opus-4-5-20251101", "claude-haiku-4-5-20251001",
];

test("every advertised Claude effort id routes and reaches Anthropic with that level", async () => {
  const connection: any = await createProviderConnection({
    provider: "claude", authType: "oauth", accessToken: "fixture", name: "claude", isActive: true,
  } as any);
  await replaceSyncedAvailableModelsForConnection("claude", connection.id, SYNCED.map((id) => ({ id, name: id })));
  const rows = ((await (
    await getUnifiedModelsResponse(new Request("http://localhost/v1/models?configuredOnly=true"))
  ).json()) as { data: Row[] }).data.filter((row) => row.id.startsWith("claude/"));
  const tiers = (id: string) => rows.find((row) => row.id === `claude/${id}`)?.capabilities.effort_tiers;

  expect(tiers("claude-haiku-5-5")).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
  expect(tiers("claude-opus-5-6")).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(tiers("claude-sonnet-4-6")).toEqual(["none", "low", "medium", "high", "max"]);
  expect(tiers("claude-opus-4-5-20251101")).not.toContain("max");
  expect(tiers("claude-haiku-4-5-20251001")).not.toContain("max");
  expect(rows.some((row) => /-max-(low|medium|high|xhigh|max)$/.test(row.id))).toBe(false);
  expect(Object.keys(REGISTRY)).toContain("claude");

  // Nothing is listed that the account catalog would make the router reject.
  for (const row of rows.filter((entry) => !entry.id.startsWith("no-think/"))) {
    expect([row.id, (await getModelInfoForRouting(row.id)).errorMessage]).toEqual([row.id, undefined]);
  }
  expect(rows.some((row) => row.id.includes("claude-sonnet-4-5-20250929"))).toBe(false);

  const aliases = rows.filter((row) => row.capabilities?.fixed_effort && row.capabilities.fixed_effort !== "none");
  expect(aliases.length).toBeGreaterThan(30);
  for (const row of aliases) {
    const effort = row.capabilities.fixed_effort;
    const model = row.id.slice("claude/".length);
    const base = model.slice(0, -(effort.length + 1));
    const routed = await getModelInfoForRouting(row.id);
    expect([model, routed.provider, routed.errorMessage]).toEqual([model, "claude", undefined]);
    for (const sourceFormat of ["openai", "claude"]) {
      const body: Row = { model, messages: [{ role: "user", content: "x" }] };
      expect(applyClaudeEffortVariant({ provider: "claude", effectiveModel: model, body, sourceFormat }).effectiveModel).toBe(base);
      // Haiku 4.5 and Opus 4.5 steer reasoning with a thinking budget instead of the effort field.
      if (!row.capabilities || /4-5/.test(base)) continue;
      const wire: Row = sourceFormat === "claude" ? body : openaiToClaudeRequest(base, body as any, true) as any;
      const sent = normalizeClaudeHaikuConstraints(wire, base) as Row;
      if (/opus-5|sonnet-5|fable|haiku-5/.test(base) || effort === "max") {
        expect([row.id, sourceFormat, sent.output_config?.effort]).toEqual([row.id, sourceFormat, effort]);
      }
    }
  }
}, 60000);

test("max survives the Responses API and thinking cannot be disabled where Anthropic forbids it", () => {
  for (const model of ["claude-opus-5-6", "claude/claude-haiku-5-5", "claude-sonnet-4-6"]) {
    expect(normalizeResponsesReasoningEffort("max", model)).toBe("max");
  }
  expect(normalizeResponsesReasoningEffort("max", "claude-haiku-4-5-20251001")).toBe("xhigh");
});
