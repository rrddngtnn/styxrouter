import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "styx-astra-effort-"));
process.env.STYX_TEST_MODE = "1";
const { splitCodexReasoningSuffix } = await import("../open-sse/executors/codex/reasoningSuffix.ts");
const { CodexExecutor } = await import("../open-sse/executors/codex.ts");
const { isModelAdvertisedByConnection } = await import("../src/domain/connectionModelRules.ts");
const { normalizeResponsesReasoningEffort } = await import("../open-sse/translator/request/openai-responses/helpers.ts");

test("Astra effort aliases resolve through account selection and Codex dispatch", () => {
  const executor = new CodexExecutor();
  for (const family of ["gpt-6-astra", "gpt-6.2-astra", "gpt-6.3-astra"]) {
    const inventory = new Set([family]);
    for (const [suffix, wireEffort] of [["low", "low"], ["medium", "medium"], ["high", "high"], ["xhigh", "xhigh"], ["max", "max"], ["ultra", "max"]]) {
      const model = `${family}-${suffix}`;
      expect(splitCodexReasoningSuffix(model)).toEqual({ baseModel: family, effort: suffix });
      expect(isModelAdvertisedByConnection(`codex/${model}`, inventory, "codex")).toBe(true);
      const body = executor.transformRequest(model, { model, reasoning: { effort: "low" } }, true, {} as any) as any;
      expect(body.model).toBe(family);
      expect(body.reasoning.effort).toBe(wireEffort);
    }
    expect(normalizeResponsesReasoningEffort("max", `codex/${family}`)).toBe("max");
  }
});

test("GPT-6.3 Astra persistent tier resolves and only exists on 6.3", () => {
  const executor = new CodexExecutor();
  const model = "gpt-6.3-astra-persistent";
  expect(splitCodexReasoningSuffix(model)).toEqual({ baseModel: "gpt-6.3-astra", effort: "persistent" });
  expect(splitCodexReasoningSuffix("gpt-6.3-astra(persistent)")).toEqual({ baseModel: "gpt-6.3-astra", effort: "persistent" });
  const body = executor.transformRequest(model, { model, reasoning: { effort: "low" } }, true, {} as any) as any;
  expect(body.model).toBe("gpt-6.3-astra");
  expect(body.reasoning.effort).toBe("disabled");
  expect(normalizeResponsesReasoningEffort("persistent", "codex/gpt-6.3-astra")).toBe("persistent");
  expect(splitCodexReasoningSuffix("gpt-6.2-astra-persistent")).toEqual({ baseModel: "gpt-6.2-astra-persistent", effort: null });
});

test("unrelated max model names remain intact", () => {
  expect(splitCodexReasoningSuffix("gpt-6.3-sol-max")).toEqual({ baseModel: "gpt-6.3-sol-max", effort: null });
});
