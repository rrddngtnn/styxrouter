import { expect, test } from "bun:test";
import {
  extractCodeAssistOnboardTierId as onboard,
  extractCodeAssistSubscriptionTier as display,
} from "../open-sse/services/codeAssistSubscription.ts";

const paid = { id: "paid-id", name: "Paid Name" };
const current = { id: "cur-id", name: "Cur Name" };
const allowedTiers = [{ id: "no", name: "No" }, { id: "def-id", name: "Def Name", isDefault: true }, { id: "def2", isDefault: true }];
const ineligibleTiers = [{}];

test("display tier precedence", () => {
  const cases: Array<[unknown, string | null]> = [
    [{ paidTier: paid, currentTier: current, allowedTiers, ineligibleTiers }, "Paid Name"],
    [{ paidTier: { id: " paid-id ", name: " " }, currentTier: current }, "paid-id"],
    [{ paidTier: {}, currentTier: current, allowedTiers }, "Cur Name"],
    [{ currentTier: { id: "cur-id", name: 3 } }, "cur-id"],
    [{ currentTier: current, ineligibleTiers: [] }, "Cur Name"],
    [{ allowedTiers }, null],
    [{ currentTier: current, ineligibleTiers, allowedTiers }, "Def Name (Restricted)"],
    [{ ineligibleTiers, allowedTiers: [{ id: "only-id", isDefault: true }] }, "only-id (Restricted)"],
    [{ currentTier: current, ineligibleTiers, allowedTiers: [{ isDefault: true }, { id: "later", isDefault: true }] }, null],
    [{ currentTier: current, ineligibleTiers, allowedTiers: [{ id: "x" }] }, null],
    [{ currentTier: current, ineligibleTiers }, null],
    [{ other: 1 }, null],
    [{}, null],
    [null, null],
    [[paid], null],
    ["x", null],
  ];
  for (const [input, expected] of cases) expect(display(input)).toBe(expected);
});

test("onboarding tier id precedence", () => {
  const cases: Array<[unknown, string]> = [
    [{ paidTier: paid, currentTier: current, allowedTiers, ineligibleTiers }, "paid-id"],
    [{ paidTier: { name: "only" }, currentTier: current, allowedTiers }, "cur-id"],
    [{ currentTier: { name: "n" }, allowedTiers }, "def-id"],
    [{ currentTier: current, allowedTiers, ineligibleTiers }, "def-id"],
    [{ allowedTiers: [null, { id: "d", isDefault: 1 }] }, "d"],
    [{ currentTier: current, allowedTiers: [{ name: "n", isDefault: true }, { id: "later", isDefault: true }], ineligibleTiers }, "cur-id"],
    [{ currentTier: current, ineligibleTiers }, "cur-id"],
    [{ allowedTiers: [{ id: "x" }] }, "legacy-tier"],
    [{ paidTier: { id: " p " } }, "p"],
    [{}, "legacy-tier"],
    [null, "legacy-tier"],
  ];
  for (const [input, expected] of cases) expect(onboard(input)).toBe(expected);
});
