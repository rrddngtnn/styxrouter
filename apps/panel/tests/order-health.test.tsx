import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderStatus } from "../src/components/AccountRouting.tsx";
import { accountsForProvider } from "../src/lib/account-management.ts";

test("redacted invalid ranks and unset ranks stay in the server's repair order", () => {
  const accounts = [
    { id: "z-unset", provider: "example", priority: null },
    { id: "valid", provider: "example", priority: 1 },
    { id: "a-malformed", provider: "example", priority: null },
  ];
  expect(accountsForProvider(accounts, "example")).toEqual(accounts);
});

test("show repair only for damaged orders, including a single unranked account", () => {
  const render = (healthy: boolean, disabled: boolean) => renderToStaticMarkup(<OrderStatus
    health={{ provider: "example", total: 1, healthy, changes: healthy ? 0 : 1, order: "", revision: "",
      issues: { nulls: healthy ? 0 : 1, zeros: 0, invalid: 0, duplicates: 0, gaps: healthy ? 0 : 1 } }}
    disabled={disabled} repair={() => {}} />);
  expect(render(true, false)).not.toContain("<button");
  expect(render(false, false)).toContain("Unset: 1");
  expect(render(false, false)).toContain("Repair priorities");
  expect(render(false, true)).toContain("disabled");
});
