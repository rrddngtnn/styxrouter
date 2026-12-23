import { expect, mock, test } from "bun:test";
import * as registry from "../open-sse/config/providerRegistry.ts";

const ALL = [
  "gemini-3-pro", "gemini-3.1-pro", "gemini-3.1-pro-preview", "gemini-3-pro-preview",
  "gemini-3.1-pro-high", "gemini-3-pro-high", "gemini-3.1-pro-low", "gemini-3-pro-low",
];
const original = { ...registry };
// A synthetic provider that serves every Gemini Pro id, so the whole candidate set is visible.
mock.module("../open-sse/config/providerRegistry.ts", () => ({
  ...original,
  getRegistryEntry: (name: string) =>
    name === "contract-all" ? { id: "contract-all", models: ALL.map((id) => ({ id })) } : original.getRegistryEntry(name),
}));
const { getModelFamily, getNextFamilyFallback, isInModelFamily } = await import("../open-sse/services/modelFamilyFallback.ts");

const EXPECTED = ALL.slice(2).sort();

test("candidate set for the unsuffixed Gemini Pro ids", () => {
  for (const model of ["gemini-3-pro", "gemini-3.1-pro"]) {
    const [first, ...rest] = getModelFamily(model, "contract-all");
    expect(first).toBe(model);
    expect(rest.sort()).toEqual(EXPECTED);
    expect(isInModelFamily(model, "contract-all")).toBe(true);
  }
});

test("walking the fallback visits each candidate once and never the requested model", () => {
  for (const model of ["gemini-3-pro", "gemini-3.1-pro"]) {
    for (const prefix of ["", "contract-all/"]) {
      const tried = new Set([prefix + model]);
      const seen: string[] = [];
      for (let next; (next = getNextFamilyFallback(prefix + model, tried, "contract-all")); ) {
        expect(seen.length).toBeLessThan(EXPECTED.length);
        seen.push(next);
        tried.add(next);
      }
      expect(seen.sort()).toEqual(EXPECTED.map((id) => prefix + id));
    }
  }
});

test("real providers only offer ids they serve", () => {
  for (const model of ["gemini-3-pro", "gemini-3.1-pro"]) {
    for (const [provider, only] of [["gemini", "gemini-3.1-pro-preview"], ["github", "gemini-3.1-pro-preview"], ["antigravity", "gemini-3.1-pro-low"]]) {
      expect(getModelFamily(model, provider)).toEqual([model, only]);
    }
    expect(getNextFamilyFallback(model, new Set([model, "gemini/gemini-3.1-pro-preview"]), "gemini")).toBeNull();
  }
});
