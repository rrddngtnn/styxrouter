import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { buildSnippets } from "../src/pages/Tools";

const root = "https://router.example/gateway";
const key = "fixture-not-for-export";
const id = "inferway/Org/Exact.Model";
const build = (url: string, target = id, extra?: string) => buildSnippets(
  "antigravity-desktop", url, key, target,
  extra === undefined ? { mode: "discover" } : { mode: "pin", additional: extra },
);

// Exercise the actual shell assignments using a stand-in for the final exec.
function run(script: string, suppliedKey = key, input = "\n", managed = false) {
  const hook = `function exec() {
    printf '%s\\n' "$AGY_LLM_GATEWAY_URL" "$AGY_LLM_GATEWAY_WIRE_PROTOCOL" "$AGY_LLM_GATEWAY_HEADERS" "\${AGY_LLM_GATEWAY_MODELS-unset}"
    [[ "$AGY_LLM_GATEWAY_API_KEY" == "$EXPECTED" && ! -v STYX_API_KEY ]] && exit 0
    exit 1
  }`;
  // Ignore machine-wide settings on the test host; /dev/null stands in for a managed file.
  const isolated = script.replaceAll("/etc/antigravity/admin_settings.json", managed ? "/dev/null" : "/dev/null/missing");
  return spawnSync("bash", ["-c", `${hook}\n${isolated}`], {
    encoding: "utf8", input, env: { STYX_API_KEY: suppliedKey, EXPECTED: key, AGY_LLM_GATEWAY_MODELS: "old" },
  });
}

test("discovery launch uses the exact gateway root, drops inherited pins, and never exports a key into the file", () => {
  const snippets = build(root + "/v1/");
  for (const { body } of snippets) expect(body).not.toContain(key);
  const policy = JSON.parse(snippets[1]!.body);
  expect(policy).not.toHaveProperty("models");
  expect(policy.gateway).toEqual({ enabled: true, url: root, wireProtocol: "openai", customHeaders: { "X-Styx-Client": "antigravity-desktop" } });
  const result = run(snippets[0]!.body);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`${root}\nopenai\nX-Styx-Client: antigravity-desktop\nunset\n`);
  expect(run(snippets[0]!.body, "").status).not.toBe(0);
  const prompted = run(snippets[0]!.body, "", `${key}\n`);
  expect(prompted.status).toBe(0);
  expect(prompted.stdout + prompted.stderr).not.toContain(key);
  const managed = run(snippets[0]!.body, key, "\n", true);
  expect(managed.status).toBe(1);
  expect(managed.stderr).toContain("managed settings");
  expect(managed.stdout).toBe("");
});

test("rejects known non-chat targets and alternatives but keeps manual IDs and mixed catalogs", () => {
  const catalog = [{ id, type: "chat" }, { id, type: "image" }, { id: "embedding", type: "embedding" },
    { id: "audio", supported_endpoints: ["audio-speech"] }];
  const pin = (target: string, additional: string) => buildSnippets("antigravity-desktop", root, key, target, { mode: "pin", additional }, catalog);
  expect(() => pin("embedding", id)).toThrow("chat model");
  expect(() => pin(id, "manual\naudio")).toThrow("chat model");
  const pins = pin(id, "manual\nclaude");
  expect(JSON.parse(pins[1]!.body).models.list).toEqual([{ modelId: id }, { modelId: "manual" }, { modelId: "claude" }]);
});

test("pinned routes keep nested IDs and case; repeated IDs are idempotent and shell syntax remains data", () => {
  const special = `alias'$(printf INJECTED)`;
  const extra = `codex/gpt-example\r\n${id}\nclaude/example\n${special}\nCombo\ncombo\n`;
  const snippets = build(root, id, extra);
  expect(build(root, id, extra + extra)).toEqual(snippets);
  const policy = JSON.parse(snippets[1]!.body);
  expect(policy.models.defaultModelId).toBe(id);
  expect(policy.models.list).toEqual([
    { modelId: id }, { modelId: "codex/gpt-example", provider: "openai" },
    { modelId: "claude/example", provider: "anthropic" }, { modelId: special }, { modelId: "Combo" }, { modelId: "combo" },
  ]);
  const result = run(snippets[0]!.body);
  expect(result.status).toBe(0);
  expect(result.stdout.split("\n")[3]).toBe(`${id},codex/gpt-example,claude/example,${special},Combo,combo`);
});

test("rejects ambiguous IDs and untrusted cleartext destinations, while allowing local tunnels", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) expect(build(`http://${host}:20128`)).toHaveLength(2);
  for (const url of ["http://router.example", "http://127.0.0.1.example", "https://secret@router.example", root + "?", root + "#", root + "\\tail"]) {
    expect(() => build(url)).toThrow();
  }
  for (const value of ["", "a,b", "a\nb", "a\0b"]) expect(() => build(root, value, "")).toThrow();
  expect(() => build(root, id, "model,bad")).toThrow();
});

test("agy CLI uses its own embedded server, header and executable, preserving arguments and pinned IDs", () => {
  const snippets = buildSnippets("antigravity-cli", root + "/v1/", key, id, { mode: "pin", additional: `Team\n${id}\nTeam` });
  const [launch, policy] = snippets;
  expect(launch!.file).toBe("styx-agy.sh");
  expect(launch!.download).toBe(launch!.file);
  for (const snippet of snippets) expect(snippet.body).not.toContain(key);
  expect(JSON.parse(policy!.body)).toMatchObject({
    gateway: { url: root, wireProtocol: "openai", customHeaders: { "X-Styx-Client": "antigravity-cli" } },
    models: { defaultModelId: id, list: [{ modelId: id }, { modelId: "Team" }] },
  });
  const result = run(launch!.body);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`${root}\nopenai\nX-Styx-Client: antigravity-cli\n${id},Team\n`);
  expect(run(launch!.body, key, "\n", true).status).toBe(1);
  const discovery = buildSnippets("antigravity-cli", root, key, "")[0]!.body;
  expect(run(discovery).stdout).toEndWith("unset\n");
  const stub = 'function exec() { printf "%s\\n" "$@"; }\n';
  const bash = spawnSync("bash", ["-c", stub + discovery.replaceAll("/etc/antigravity/admin_settings.json", "/dev/null/missing"),
    "launcher", "--model", id, "-p", "two words"], { encoding: "utf8", env: { STYX_API_KEY: key } });
  expect(bash.status).toBe(0);
  expect(bash.stdout).toBe(`agy\n--no-server\n--model\n${id}\n-p\ntwo words\n`);
  expect(() => buildSnippets("antigravity-cli", "http://router.example", key, id)).toThrow("HTTPS");
});
