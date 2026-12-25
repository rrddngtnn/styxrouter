import { expect, test } from "bun:test";
import { codexSpeed, mergePolicy, policySnapshot } from "../src/lib/routing-policy.ts";

const base = policySnapshot({ requestRetry: 2, maxRetryIntervalSec: 30, debugMode: false });

test("a draft without edits adopts saved values without review", () => {
  const latest = { ...base, requestRetry: 5 };
  const result = mergePolicy(base, base, latest);
  expect(result).toMatchObject({ merged: latest, edits: [], needsReview: false });
});

test("an unchanged snapshot never asks for review, whatever the draft holds", () => {
  const draft = { ...base, debugMode: true };
  expect(mergePolicy(base, draft, base)).toMatchObject({ merged: draft, edits: ["debugMode"], needsReview: false });
});

test("merge keeps both sides and never sends untouched fields back", () => {
  const draft = { ...base, requestRetry: 7, debugMode: true };
  const latest = { ...base, requestRetry: 4, maxRetryIntervalSec: 90 };
  const result = mergePolicy(base, draft, latest);
  expect(result.merged).toEqual({ ...latest, requestRetry: 7, debugMode: true });
  expect(result.edits).toEqual(["requestRetry", "debugMode"]);
  expect(result.conflicts).toEqual(["requestRetry"]);
  expect(result.adopted).toEqual(["maxRetryIntervalSec"]);
  expect(result.needsReview).toBe(true);
});

test("the same change on both sides is not a conflict", () => {
  const same = { ...base, requestRetry: 4 };
  expect(mergePolicy(base, same, same)).toMatchObject({ edits: [], needsReview: false });
});

test("Codex speed reads stored aliases the way the server applies them", () => {
  expect(codexSpeed({ enabled: true, tier: "fast" })).toBe("priority");
  expect(codexSpeed({ enabled: true })).toBe("priority");
  expect(codexSpeed({ enabled: false })).toBe("default");
  expect(codexSpeed({ enabled: true, tier: "flex" })).toBe("flex");
  expect(codexSpeed(undefined)).toBe("default");
});
