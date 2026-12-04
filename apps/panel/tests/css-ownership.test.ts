import {test, expect} from "bun:test";
import {readFileSync} from "node:fs";

test("classic reduced-motion rules cover workspace motion without disabling the whole document", () => {
  const css = readFileSync(new URL("../src/main.css", import.meta.url), "utf8");
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.page-motion,[^}]*animation: none/);
  expect(css).not.toMatch(/\*\s*,\s*\*::before\s*,\s*\*::after\s*\{\s*animation: none/);
});
