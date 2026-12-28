import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CountedFilter, countedChoices } from "../src/components/PanelControls.tsx";
import { PanelSelect, panelChoices } from "../src/components/PanelSelect.tsx";
import { accountsForProvider } from "../src/lib/account-management.ts";
import { translate } from "../src/lib/preferences-core.ts";
import { previewReason } from "../src/lib/routing-preview.ts";

test("account tabs preserve full provider ranks and stable tie order", () => {
  const rows = [
    { id: "other", provider: "other", priority: 1 },
    { id: "alpha", provider: "dual", authType: "api_key", priority: 3 },
    { id: "hidden", provider: "dual", authType: "oauth", priority: 2, isActive: false },
    { id: "zulu", provider: "dual", authType: "apikey", priority: 1 },
    { id: "beta", provider: "dual", authType: "apikey", priority: 1 },
  ];
  expect(accountsForProvider(rows, "dual").map(c => c.id)).toEqual(["zulu", "beta", "hidden", "alpha"]);
  expect(accountsForProvider(rows, "dual", "apikey").map(c => c.priority)).toEqual([1, 1, 3]);
  expect(accountsForProvider(rows, "dual", "oauth").map(c => c.priority)).toEqual([2]);
});

test("counted filters retain an evicted selection, even on an empty feed", () => {
  for (const values of [[], ["selected", "selected"]]) {
    const html = renderToStaticMarkup(<CountedFilter label="Reason" allLabel="All reasons" values={values}
      value="quotaPolicy" onChange={() => {}} />);
    const all = renderToStaticMarkup(<CountedFilter label="Reason" allLabel="All reasons" values={values}
      value="all" onChange={() => {}} />);
    expect(all).toContain(`All reasons (${values.length})`);
    expect(html).toContain('data-value="quotaPolicy"');
    expect(html).toContain('quotaPolicy (0)');
    if (values.length) expect(countedChoices(values, "quotaPolicy")).toContainEqual({ value: "selected", label: "selected (2)" });
  }
});

test("controlled choices preserve distinct IDs, empty values, numeric equivalents and disabled states", () => {
  const options = [{ value: "", label: "All" }, { value: "a", label: "Same", disabled: true },
    { value: "A", label: "Same" }, "a", ":", { value: 8, label: "Eight" }, "8"];
  const choices = panelChoices(options);
  expect([...choices.keys()]).toEqual(["", "a", "A", ":", "8"]);
  expect(choices.get("a")?.disabled).toBe(true);
  expect(panelChoices([...options, ...options])).toEqual(choices);
  const html = renderToStaticMarkup(<PanelSelect label="Size" value={8} options={options} disabled onValueChange={() => { throw Error("unexpected change"); }} />);
  expect(html).toContain('role="combobox"');
  expect(html).toContain('aria-label="Size"');
  expect(html).toContain('disabled=""');
  expect(html).toContain('Eight');
});

test("Indonesian routing copy preserves identifiers, counts and diagnostic details", () => {
  const tr = (key: string, values?: Record<string, string | number>) => translate("id", key, values);
  expect(tr("Inherit global ({0})", { 0: "least-used" })).toBe("Ikuti pengaturan global (least-used)");
  expect(tr("Latest {0} of {1} events", { 0: 100, 1: 1000 })).toBe("100 peristiwa terbaru dari 1000");
  expect(previewReason("account cooldown (17s remaining)", tr)).toBe("jeda akun (tersisa 17 dtk)");
  expect(previewReason("missing required tag (@team)", tr)).toBe("tag wajib tidak ada (@team)");
  for (const key of ["Reload rules", "Reload bindings", "Save strategy", "Use global settings", "Priority", "Keep my draft"]) {
    expect(tr(key)).not.toBe(key);
  }
});
