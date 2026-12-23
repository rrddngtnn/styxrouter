import { beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  __resetCodexTurnStateOriginsForTesting as reset,
  isCrossAccountCodexTurnState as cross,
  noteCodexTurnStateProvenance as note,
  readCodexTurnStateHeader as read,
} from "../open-sse/config/codexTurnState.ts";

const TTL = 7_200_000;
beforeEach(() => {
  reset();
  setSystemTime();
});

test("header reading", () => {
  expect(read(new Headers({ "X-Codex-Turn-State": " blob " }))).toBe("blob");
  expect(read({ "X-CODEX-TURN-STATE": " blob " })).toBe("blob");
  expect(read({ "x-codex-turn-state": "  " })).toBeNull();
  expect(read({ "x-codex-turn-state": 5 })).toBeNull();
  expect(read({ "x-codex-turn-state": "", "X-Codex-Turn-State": "b" })).toBe("b");
  for (const h of [null, undefined, {}, new Headers()]) expect(read(h as any)).toBeNull();
});

test("only a different account for the same session is cross-account", () => {
  note(" s1 ", " acct-a ", 1000);
  expect(cross("s1", "acct-a", 1001)).toBe(false);
  expect(cross(" s1", "acct-a ", 1001)).toBe(false);
  expect(cross("s1", "acct-b", 1001)).toBe(true);
  expect(cross("s2", "acct-b", 1001)).toBe(false);
  note("s1", "acct-b", 1002);
  expect(cross("s1", "acct-b", 1003)).toBe(false);
  expect(cross("s1", "acct-a", 1003)).toBe(true);
});

test("blank or non-string identifiers are ignored", () => {
  note("s", "a", 0);
  for (const bad of ["", "  ", null, undefined, 5]) {
    note("s", bad, 0);
    note(bad as any, "b", 0);
    expect(cross("s", bad, 1)).toBe(false);
    expect(cross(bad as any, "b", 1)).toBe(false);
  }
  expect(cross("s", "b", 1)).toBe(true);
});

test("records expire exactly two hours after the last write", () => {
  note("s", "a", 1000);
  expect(cross("s", "b", 1000 + TTL - 1)).toBe(true);
  expect(cross("s", "b", 1000 + TTL)).toBe(false);
  // an expired record is gone, even for an earlier clock reading
  expect(cross("s", "b", 1001)).toBe(false);
  note("s", "a", 1000);
  note("s", "a", 5000);
  expect(cross("s", "b", 1000 + TTL)).toBe(true);
});

test("wall clock is used when no time is given", () => {
  setSystemTime(new Date(10_000));
  note("s", "a");
  setSystemTime(new Date(10_000 + TTL - 1));
  expect(cross("s", "b")).toBe(true);
  setSystemTime(new Date(10_000 + TTL));
  expect(cross("s", "b")).toBe(false);
});

test("many writes keep live records and reset forgets them", () => {
  note("keep", "a", 0);
  for (let i = 0; i < 600; i++) note(`s${i}`, "a", 1);
  expect(cross("keep", "b", 2)).toBe(true);
  expect(cross("s0", "b", 2)).toBe(true);
  reset();
  expect(cross("keep", "b", 2)).toBe(false);
});
