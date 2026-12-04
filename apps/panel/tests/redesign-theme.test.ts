import {expect, test} from "bun:test";
import {readFileSync} from "node:fs";
const css = readFileSync(new URL("../src/main.css", import.meta.url), "utf8");

test("classic dark and light themes use neutral surfaces and indigo accents", () => {
  for (const value of ["--bg: #f5f6f8", "--bg: #08090a", "--accent: #4658b7", "--accent: #5e6ad2"]) expect(css).toContain(value);
});

test("classic primary controls have an explicit foreground and shell controls show keyboard focus", () => {
  expect(css).toMatch(/\.btn-add\s*\{[^}]*background: var\(--accent\);[^}]*color: #ffffff;/);
  expect(css).toMatch(/\.shell-responsive :is\(button, a\):focus-visible[^}]*outline-offset: 2px/);
  expect(readFileSync(new URL("../src/lib/preferences.tsx", import.meta.url), "utf8")).toContain('accentColor="indigo" grayColor="slate"');
});
