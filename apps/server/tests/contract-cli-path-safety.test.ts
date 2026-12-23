import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkKnownPath, getLookupEnv, locateCommand } from "../src/shared/services/cliRuntime.ts";

const dir = fs.mkdtempSync(path.join(os.homedir(), "safe-"));
const make = (name: string, mode = 0o755) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, "#!/bin/sh\necho 1\n".padEnd(64, "#"), { mode });
  return file;
};
const BANNED = ["&", "|", ";", "<", ">", "(", ")", "`", "$", "^", "%", "!"];

test("existing files with shell metacharacters in the path are refused", async () => {
  for (const c of BANNED) {
    const file = make(`a${c}b`);
    const refused = { installed: false, commandPath: null, reason: "unsafe_path" };
    expect(await checkKnownPath(file)).toEqual(refused);
    expect(await locateCommand(file, {})).toEqual(refused);
  }
});

test("other characters are accepted", async () => {
  for (const name of ["plain", "with space", "q'uote\"", "st*r?", "[b]{c}#~=,+@", "d..d", "ünï"]) {
    const file = make(name);
    const ok = { installed: true, commandPath: file, reason: null };
    expect(await checkKnownPath(file)).toEqual(ok);
    expect(await locateCommand(file, {})).toEqual(ok);
  }
}, 30000);

test("relative and empty paths are refused", async () => {
  expect((await checkKnownPath("relative/bin")).reason).toBe("not_absolute");
  expect((await checkKnownPath("")).reason).toBe("not_absolute");
  expect((await locateCommand("relative/bin", {})).reason).toBe("unsafe_path");
  expect((await locateCommand("./x", {})).reason).toBe("unsafe_path");
});

test("safe paths go on to the filesystem checks", async () => {
  expect((await checkKnownPath(path.join(dir, "missing"))).reason).toBe("not_found");
  expect((await locateCommand(path.join(dir, "missing"), {})).reason).toBe("not_found");
  const plain = make("noexec", 0o644);
  expect(await checkKnownPath(plain)).toEqual({ installed: true, commandPath: plain, reason: "not_executable" });
});

test("extra search paths are filtered by the same rules", () => {
  const good = "/opt/contract good";
  const bad = [...BANNED.map((c) => `/opt/bad${c}x`), "relative/dir"];
  process.env.CLI_EXTRA_PATHS = [good, ...bad].join(path.delimiter);
  const entries = String(getLookupEnv().PATH).split(path.delimiter);
  delete process.env.CLI_EXTRA_PATHS;
  expect(entries).toContain(good);
  for (const entry of bad.filter((b) => !b.includes(path.delimiter))) expect(entries).not.toContain(entry);
});
