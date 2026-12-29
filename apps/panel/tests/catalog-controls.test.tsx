import { appendModelLine } from "../src/lib/model-selection.ts";
import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPicker, modelSuggestions } from "../src/components/ModelPicker.tsx";
import { EmptyState, LoadingState } from "../src/components/PageStates.tsx";
import { filterProviders } from "../src/lib/provider-search.ts";

test("model additions retain manual IDs, preserve fallback order and optionally deduplicate restrictions", () => {
  expect(appendModelLine("codex/gpt-5", " private/CaseSensitive ")).toBe("codex/gpt-5\nprivate/CaseSensitive");
  expect(appendModelLine("codex/gpt-5", "codex/gpt-5", true)).toBe("codex/gpt-5");
  expect(appendModelLine("codex/gpt-5", "codex/gpt-5")).toBe("codex/gpt-5\ncodex/gpt-5");
  expect(appendModelLine("codex/gpt-5", "  ")).toBe("codex/gpt-5");
});

test("owned pages wire catalog pickers, search and reusable states", () => {
  const page = (name: string) => readFileSync(new URL(`../src/pages/${name}.tsx`, import.meta.url), "utf8");
  expect(page("Providers")).toContain('aria-label={tr("Search providers")}');
  expect(page("Providers")).toContain("filterProviders(nodes, search)");
  for (const name of ["Providers", "Keys", "Routing"]) {
    expect(page(name)).toContain("<LoadingState");
    expect(page(name)).toContain("<EmptyState");
  }
  expect(page("Keys")).toContain("<ModelPicker");
  expect(page("Routing").split("<ModelPicker").length - 1).toBe(2);
});

test("provider detail rotation does not introduce a hook after conditional loading returns", () => {
  const source = readFileSync(new URL("../src/pages/Providers.tsx", import.meta.url), "utf8");
  const detail = source.slice(source.indexOf("export function ProviderDetail"));
  expect(detail.indexOf("const rotatingAccount")).toBeLessThan(detail.indexOf("if (loading && !target)"));
});

test("model picker starts collapsed with an accessible label and manual-entry hint", () => {
  const html = renderToStaticMarkup(<ModelPicker label="Add model" value="" onChange={() => {}} catalog={[{ id: "codex/gpt-5" }]} />);
  expect(html).toContain('role="combobox"');
  expect(html).toContain('aria-autocomplete="list"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain('aria-activedescendant');
  expect(html).not.toContain('role="listbox"');
  expect(html).not.toContain('<datalist');
  const inputId = html.match(/<input[^>]* id="([^"]+)"/)?.[1];
  const hintId = html.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(html).toContain(`for="${inputId}">Add model</label>`);
  expect(html).toContain(`id="${hintId}"`);
  expect(html).toContain("Choose a catalog model or enter an ID manually.");
});

test("model picker preserves unlisted manual IDs verbatim even without a catalog", () => {
  const html = renderToStaticMarkup(<ModelPicker label="Add model" value=" private/CaseSensitive " onChange={() => {}}
    catalog={[{ id: "codex/gpt-5" }]} />);
  expect(html).toContain('value=" private/CaseSensitive "');
  const disabled = renderToStaticMarkup(<ModelPicker label="Add model" value="no-think/private/Model" onChange={() => {}} catalog={[]} disabled />);
  expect(disabled).toContain('disabled=""');
  expect(disabled).toContain('value="no-think/private/Model"');
  expect(disabled).toContain("No configured models. Enter a model ID manually.");
});

test("model suggestions match names and IDs, deduplicate exact IDs and keep stable effort groups", () => {
  const catalog = [
    { id: "codex/gpt-5-high", capabilities: { fixed_effort: "high" } },
    { id: "codex/gpt-5", name: "Coding Assistant" },
    { id: "no-think/codex/gpt-5", name: "Coding Assistant" },
    { id: "codex/gpt-5", name: "Duplicate" },
    { id: "codex/gpt-5-low", capabilities: { fixed_effort: "low" } },
    { id: "codex/GPT-5" },
  ];
  const ordered = [catalog[1], catalog[5], catalog[0], catalog[4]];
  expect(modelSuggestions(catalog, "")).toEqual(ordered);
  expect(modelSuggestions(ordered, "")).toEqual(ordered);
  expect(modelSuggestions(catalog, " CODEX/gPt ")).toEqual(ordered);
  expect(modelSuggestions(catalog, "aSSISTant")).toEqual([catalog[1]]);
  expect(modelSuggestions(catalog, "private/CaseSensitive")).toEqual([]);
  expect(modelSuggestions(catalog, "no-think/", true)).toEqual([catalog[2]]);
});

test("reusable states announce loading and expose a useful empty action", () => {
  const loading = renderToStaticMarkup(<LoadingState label="Loading providers" />);
  expect(loading).toContain('role="status"');
  expect(loading).toContain('aria-busy="true"');
  expect(loading).toContain("Loading providers");
  const empty = renderToStaticMarkup(<EmptyState title="No matching providers" description="Try a different search." action={<button>Clear search</button>} />);
  expect(empty).toContain("No matching providers");
  expect(empty).toContain("Clear search");
});

test("provider search matches id, name, vendor and custom prefix without case sensitivity", () => {
  const rows = [
    { id: "codex", name: "Code service", vendor: "OpenAI" },
    { id: "node-1", name: "Private endpoint", prefix: "Muse" },
  ];
  for (const query of ["codex", "code SERVICE", "openai", " OpenAI "]) {
    expect(filterProviders(rows, query)).toEqual([rows[0]]);
  }
  expect(filterProviders(rows, "muse")).toEqual([rows[1]]);
  expect(filterProviders(rows, "missing")).toEqual([]);
  expect(filterProviders(rows, "  ")).toEqual(rows);
});
