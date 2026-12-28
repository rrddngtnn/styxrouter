import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { buildSnippets } from "../src/pages/Tools";
import { translate } from "../src/lib/preferences-core.ts";

const root = "https://router.example/team";
const key = "synthetic-secret-sentinel";
const model = "provider/Org/claude-sonnet-4-6";
const pin = (additional: string) => ({ mode: "pin" as const, additional });

test("Desktop imports a key-free gateway profile, not Claude Code's environment settings", () => {
  const recipes = buildSnippets("claude-desktop", `${root}/v1/`, key, model);
  expect(recipes).toHaveLength(1);
  const profile = recipes[0]!;
  expect(profile.download).toBe("styx-claude-desktop.json");
  expect(profile.body).not.toContain(key);
  expect(JSON.parse(profile.body)).toEqual({
    inferenceProvider: "gateway", inferenceGatewayBaseUrl: root, inferenceGatewayAuthScheme: "bearer",
    inferenceCredentialKind: "static", inferenceGatewayApiKey: "YOUR_STYX_KEY",
    inferenceCustomHeaders: { "X-Styx-Client": "claude-desktop" }, modelDiscoveryEnabled: true,
  });
  expect(buildSnippets("claude-desktop", root, "", "")).toEqual(recipes);
  const cli = buildSnippets("claude-code", root, key, model);
  expect(JSON.parse(cli[1]!.body).env.ANTHROPIC_BASE_URL).toBe(root);
  expect(cli[0]!.body).not.toContain("inferenceProvider");
});

test("pins preserve the exact default and nested IDs in order; unsupported pins fail visibly", () => {
  const other = "bedrock/us.anthropic.claude-opus-4.6";
  const catalog = [{ id: model, type: "image" }, { id: model, type: "chat" }, { id: "blocked/claude-test", type: "embedding" }];
  const build = (id: string, extra: string) => buildSnippets("claude-desktop", root, key, id, pin(extra), catalog);
  const profile = JSON.parse(build(model, `${other}\r\n${model}\n${other}\n${model.toLowerCase()}`)[0]!.body);
  expect(profile.modelDiscoveryEnabled).toBe(false);
  expect(profile.inferenceModels).toEqual([{ name: model }, { name: other }, { name: model.toLowerCase() }]);
  for (const invalid of ["sonnet", "codex/gpt-5.4", "google/gemini-pro", "claude/vendor/gpt-4", "Team", "blocked/claude-test", "claude-x,b", "claude-x\0", "two ids/claude-sonnet-4-6"]) {
    expect(() => build(invalid, "")).toThrow();
    expect(() => build(model, invalid)).toThrow();
  }
  expect(() => build("", model)).toThrow();
});

test("the keyring setup command and credential helper use the same literal attributes, without a key", () => {
  const url = `${root}/o'hare/$(echo-injected)`;
  const [profile, store] = buildSnippets("claude-desktop", url + "/v1", key, model, pin(""), [], "keyring");
  const config = JSON.parse(profile!.body);
  expect(config.inferenceCredentialKind).toBe("helper-script");
  expect(config.inferenceCredentialHelper).toBe("/usr/bin/secret-tool");
  expect(config.inferenceCredentialHelperArgs).toEqual(["lookup", "application", "styx-claude-desktop", "gateway", url]);
  expect(config).not.toHaveProperty("inferenceGatewayApiKey");
  expect(store!.download).toBeUndefined();
  expect(profile!.body + store!.body).not.toContain(key);
  // Replace the executable, not the arguments; never read or write an actual keyring.
  const command = store!.body.replace(/^\/usr\/bin\/secret-tool /, "record ");
  expect(command).toStartWith("record ");
  const r = spawnSync("bash", ["-c", `record() { printf '%s\\n' "$@"; }\n${command}`], { encoding: "utf8", env: {} });
  expect(r.status).toBe(0);
  expect(r.stderr).toBe("");
  expect(r.stdout.trimEnd().split("\n")).toEqual(["store", expect.stringMatching(/^--label=/), ...config.inferenceCredentialHelperArgs.slice(1)]);
});

test("rejects unsafe destinations and helper arguments; local tunnels remain available", () => {
  const profile = (base: string) => buildSnippets("claude-desktop", base, key, "", { mode: "discover" }, [], "keyring");
  for (const url of ["http://router.example", "http://127.0.0.1.example", "https://user@router.example", root + "?token=test", root + "#a", root + "/a%20b", root + "/" + "a".repeat(1024)]) {
    expect(() => profile(url)).toThrow();
  }
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    const url = `http://${host}:20128`;
    expect(JSON.parse(profile(url)[0]!.body).inferenceGatewayBaseUrl).toBe(url);
  }
  for (const label of ["Download JSON", "Claude Desktop model picker", "Store key", "Credential source", "Default model"]) {
    expect(translate("id", label)).not.toBe(label);
  }
});
