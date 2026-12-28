import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { buildSnippets } from "../src/pages/Tools";

const root = "https://router.example/prefix";
const placeholder = "YOUR_STYX_KEY";
const key = `fixture'"$HOME\`$(echo injected)`;

// Run the pasted command in a shell, with a stand-in for agy and no network.
function run(command: string, supplied = key) {
  const stub = `agy() {
    [[ "$AGY_LLM_GATEWAY_API_KEY" == "$EXPECTED" ]] || return 1
    printf '%s\\n' "$AGY_LLM_GATEWAY_URL" "$AGY_LLM_GATEWAY_WIRE_PROTOCOL" "$AGY_LLM_GATEWAY_HEADERS" "$AGY_LLM_GATEWAY_MODELS" "$@"
  }`;
  return spawnSync("bash", ["-ec", `${stub}\n${command}\n[[ "$AGY_LLM_GATEWAY_MODELS" == inherited && ! -v AGY_LLM_GATEWAY_API_KEY ]]`], {
    encoding: "utf8", env: { STYX_API_KEY: supplied, EXPECTED: key, AGY_LLM_GATEWAY_MODELS: "inherited" },
  });
}

test("the CLI discovers models without importing the Desktop pins, launcher or admin policy", () => {
  const recipes = buildSnippets("antigravity-cli", root + "/v1/", placeholder, "", { mode: "pin", additional: "Team" });
  expect(recipes).toHaveLength(1);
  const [cli] = recipes;
  expect(cli!.download).toBeUndefined();
  expect(cli!.body).not.toContain("admin_settings.json");
  const listed = run(cli!.body + " models");
  expect(listed.status).toBe(0);
  expect(listed.stdout).toBe(`${root}\nopenai\nX-Styx-Client: antigravity-cli\n\n--no-server\nmodels\n`);
  expect(run(cli!.body, "").status).not.toBe(0);
  expect(() => buildSnippets("antigravity-cli", "http://router.example", key, "")).toThrow("HTTPS");
});

test("the CLI treats the optional exact model and confirmed key as literal shell data", () => {
  const model = `vendor/Org/Exact.Model'$(echo injected)`;
  const command = buildSnippets("antigravity-cli", root, key, model)[0]!.body;
  const result = run(command, "");
  expect(result.status).toBe(0);
  expect(result.stdout).toEndWith(`--no-server\n--model\n${model}\n`);
  expect(result.stdout + result.stderr).not.toContain(key);
});
