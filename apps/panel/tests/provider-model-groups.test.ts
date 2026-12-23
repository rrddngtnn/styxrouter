import { expect, test } from "bun:test";
import { providerModelGroups } from "../src/pages/ProviderModels.tsx";

test("provider groups mix origins by version and preserve literal models and stored names", () => {
  const rows = [
    { id: "qwen3.5", displayName: "Qwen 3.5 (Provider)", origin: "built-in" },
    { id: "qwen3.7", displayName: "Qwen 3.7 (Provider)", origin: "synced" },
    { id: "qwen3.7-max", displayName: "Qwen 3.7 Max (Provider)", origin: "built-in" },
    { id: "qwen3.7-low", origin: "built-in", fixedEffort: "low", baseLocalId: "qwen3.7" },
    { id: "qwen3.7-high", name: "stored", displayName: "Qwen 3.7 High (Provider)", origin: "manual" },
  ];
  const groups = providerModelGroups(rows, "");
  expect(groups.map(g => g.row.id)).toEqual(["qwen3.7", "qwen3.5", "qwen3.7-high", "qwen3.7-max"]);
  expect(groups[2]?.row.name).toBe("stored");
  expect(providerModelGroups(rows, "3.7-low")).toEqual([{ row: rows[1], aliases: [rows[3]] }]);
});
