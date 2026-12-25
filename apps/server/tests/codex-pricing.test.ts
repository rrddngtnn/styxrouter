import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { getPricingForModel, updatePricing } from "../src/lib/db/settings";
import { calculateCost } from "../src/lib/usage/costCalculator";
import { getPricingForModel as getDefaultPricingForModel } from "../src/shared/constants/pricing";

const million = { input: 1_000_000, output: 1_000_000 };
const cost = (model: string, serviceTier?: string) => calculateCost("codex", model, million, { serviceTier });

test("Codex models and their effort aliases are priced, with Fast at exactly twice Standard", async () => {
  const expected: Record<string, number> = {
    "gpt-6.3-astra": 48, "gpt-6.2-astra": 48, "gpt-6-astra": 60, "gpt-6.2-sol": 12, "gpt-6.1-sol": 12, "gpt-6-sol": 12,
    "gpt-6.1-terra": 6, "gpt-6-luna": 0.6, "gpt-5.6-sol": 35, "gpt-5.6-terra": 14, "gpt-5.6-luna": 1.4, "gpt-5.4": 17.5,
  };
  for (const [model, standard] of Object.entries(expected)) {
    expect([model, await cost(model)]).toEqual([model, expect.closeTo(standard)]);
    expect([model, await cost(model, "priority")]).toEqual([model, expect.closeTo(standard * 2)]);
  }
  for (const alias of ["gpt-6.3-astra-persistent", "codex/gpt-6.3-astra-ultra", "gpt-6.3-astra(max)", "gpt-6.3-astra-high"]) {
    expect([alias, await cost(alias)]).toEqual([alias, expect.closeTo(48)]);
    expect([alias, await cost(alias, "priority")]).toEqual([alias, expect.closeTo(96)]);
    expect(getDefaultPricingForModel("cx", alias.replace("codex/", ""))).toBeTruthy();
  }
  expect(await cost("gpt-5.5")).toBeCloseTo(35);
});

test("cached input, cache writes and reasoning are billed at their own rates", async () => {
  const usage = { input: 3_000_000, cacheRead: 1_000_000, cacheCreation: 1_000_000, output: 1_000_000, reasoning: 500_000 };
  expect(await calculateCost("codex", "gpt-6.3-astra", usage)).toBeCloseTo(8 + 0.4 + 10 + 40);
  expect(await calculateCost("codex", "gpt-5.4", usage)).toBeCloseTo(2.5 + 0.25 + 2.5 + 15);
});

test("resale providers keep their own prices and operator prices still win", async () => {
  expect(getDefaultPricingForModel("kiro", "gpt-5.6-terra")?.input).toBe(2.5);
  expect(getDefaultPricingForModel("kiro", "gpt-5.6-luna")?.input).toBe(1);
  expect(getDefaultPricingForModel("openai", "gpt-5.6-luna")?.input).toBe(0.2);
  expect(getDefaultPricingForModel("openai", "gpt-5.4")?.input).toBe(2.5);
  await updatePricing({ cx: { "gpt-6-sol": { input: 7 } } });
  expect((await getPricingForModel("codex", "gpt-6-sol-high"))?.input).toBe(7);
});
