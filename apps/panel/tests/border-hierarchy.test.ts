import {test, expect} from "bun:test";
import {readFileSync} from "node:fs";

const css = readFileSync(new URL("../src/main.css", import.meta.url), "utf8");
test("the classic themes distinguish normal and subtle borders", () => {
  const rootRules = [...css.matchAll(/:root(?:\[data-theme="light"\])?\s*\{([^}]+)\}/g)];
  expect(rootRules).toHaveLength(2);
  for (const [, rule] of rootRules) {
    const normal = rule.match(/--border:\s*([^;]+)/)?.[1];
    const subtle = rule.match(/--border-subtle:\s*([^;]+)/)?.[1];
    expect(normal).toBeDefined();
    expect(subtle).toBeDefined();
    expect(normal).not.toBe(subtle);
  }
});
