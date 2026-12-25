import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderStatus } from "../src/components/AccountRouting.tsx";
import { accountsForProvider, changedPriorities } from "../src/lib/account-management.ts";

test("redacted invalid ranks and unset ranks stay in the server's repair order", () => {
  const accounts = [
    { id: "z-unset", provider: "example", priority: null },
    { id: "valid", provider: "example", priority: 1 },
    { id: "a-malformed", provider: "example", priority: null },
  ];
  expect(accountsForProvider(accounts, "example")).toEqual(accounts);
  expect(changedPriorities(accounts).map(rank => rank.to)).toEqual([1, 2, 3]);
  expect(changedPriorities(accounts.map((a, i) => ({ ...a, priority: i + 1 })))).toEqual([]);
});

test("show repair only for damaged orders, including a single unranked account", () => {
  const render = (healthy: boolean, disabled: boolean) => renderToStaticMarkup(<OrderStatus
    health={{ provider: "example", total: 1, healthy, changes: healthy ? 0 : 1, order: "", revision: "",
      preview: healthy ? [] : [{ id: "fixture", from: null, to: 1 }],
      issues: { nulls: healthy ? 0 : 1, zeros: 0, invalid: 0, duplicates: 0, gaps: healthy ? 0 : 1 } }}
    names={new Map([["fixture", "Example account"]])} disabled={disabled} repair={() => {}} />);
  expect(render(true, false)).not.toContain("<button");
  expect(render(false, false)).toContain("Unset: 1");
  expect(render(false, false)).toContain("Repair priorities");
  expect(render(false, false)).toContain("Example account");
  expect(render(false, false)).toContain("Unset → #1");
  expect(render(false, true)).toContain("disabled");
});
