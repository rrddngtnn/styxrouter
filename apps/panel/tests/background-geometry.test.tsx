import {expect, test} from "bun:test";
import {readFileSync} from "node:fs";

test("classic shell does not mount the redesign-only background decoration", () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  expect(read("main.tsx")).not.toContain("background-geometry.css");
  expect(read("components/shell/ShellFrame.tsx")).not.toContain("DecorativeGeometry");
});
