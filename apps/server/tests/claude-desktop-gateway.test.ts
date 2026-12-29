import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createApiKey, updateApiKeyPermissions } from "../src/lib/db/apiKeys";
import { desktopModelEntry, restoreDesktopModel } from "../src/shared/utils/desktopRoutes";
import { createProviderConnection } from "../src/lib/db/providers";
import { createCombo } from "../src/lib/db/combos";
import { comboNameSchema } from "../src/shared/validation/schemas/combo";
import { startTestServer } from "./helpers/start-test-server";
import { stopTestProcess } from "./helpers/stop-test-process";

const models = ["fixture-messages", "fixture-responses", "fixture-gemini"] as const;
type UpstreamCall = { model: string; auth: boolean; url: string; body: Record<string, any> };
const firstTurn = [{ role: "user", content: "request-tool" }];
const toolOutput = "fixture-tool-result";
let server: Awaited<ReturnType<typeof startTestServer>>;
let key: string;

beforeAll(async () => {
  await createProviderConnection({
    provider: "opencode-zen", authType: "apikey", apiKey: "opencode-fixture-upstream",
    name: "Claude Desktop fixture", isActive: true,
  });
  key = (await createApiKey("claude-desktop-fixture", "test-machine")).key;
  await createCombo({ name: "Team Router", strategy: "priority", models: ["opencode-zen/fixture-responses"], isActive: true });
  // Inherit the isolated runner's dotenv-free working directory and sandbox database.
  server = await startTestServer(process.execPath, {
    env: { ...process.env, STYX_DISABLE_TOKEN_HEALTHCHECK: "1", DISABLE_PROVIDER_LIMITS_AUTO_SYNC: "1" },
  }, new URL("./helpers/opencode-contract-server.ts", import.meta.url));
}, 60_000);

afterAll(() => stopTestProcess(server?.proc));

function postMessages(model: string, stream: boolean, messages: unknown[], bearer?: string, options: { review?: boolean; count?: boolean } = {}) {
  return fetch(`${server.base}/v1/messages${options.count ? "/count_tokens" : ""}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "x-styx-client": "claude-desktop",
      ...(options.review ? { "anthropic-beta": "dangerous-tool-use-2026-09-03" } : {}),
      "cache-control": "no-cache",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({
      model, stream, max_tokens: 64, messages,
      ...(options.review ? { safeguards: { fixture: true } } : {}),
      tools: [{
        name: "read_file",
        input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      }],
    }),
  });
}

async function upstreamCalls() {
  const response = await fetch(`${server.base}/fixture/calls`);
  expect(response.status).toBe(200);
  return response.json() as Promise<UpstreamCall[]>;
}

async function readBlock(response: Response, stream: boolean, type: "tool_use" | "text") {
  const wire = await response.text();
  expect({ status: response.status, wire }).toMatchObject({ status: 200 });
  expect(response.headers.get("content-type")).toContain(stream ? "text/event-stream" : "application/json");
  const stopReason = type === "tool_use" ? "tool_use" : "end_turn";
  if (!stream) {
    const message = JSON.parse(wire);
    expect(message).toMatchObject({ type: "message", role: "assistant", stop_reason: stopReason });
    const blocks = message.content.filter((block: { type: string }) => block.type === type);
    expect(blocks).toHaveLength(1);
    return blocks[0];
  }

  // The fixture splits upstream SSE every seven bytes. Check the client-visible
  // event envelope and reassemble the single content block from its deltas.
  const events = wire.split(/\r?\n\r?\n/).flatMap((frame) => {
    const data = frame.match(/^data: *(.*)$/m)?.[1];
    if (!data) return [];
    const event = JSON.parse(data);
    expect(frame.match(/^event: *(.*)$/m)?.[1]).toBe(event.type);
    return event.type === "ping" ? [] : [event];
  });
  const [start, open] = events;
  const [close, finish, stop] = events.slice(-3);
  expect(start).toMatchObject({ type: "message_start", message: { type: "message", role: "assistant" } });
  expect(open).toMatchObject({ type: "content_block_start", index: 0, content_block: { type } });
  expect(close).toMatchObject({ type: "content_block_stop", index: 0 });
  expect(finish).toMatchObject({ type: "message_delta", delta: { stop_reason: stopReason } });
  expect(stop.type).toBe("message_stop");
  const deltaType = type === "tool_use" ? "input_json_delta" : "text_delta";
  const value = events.slice(2, -3).map((event) => {
    expect(event).toMatchObject({ type: "content_block_delta", index: 0, delta: { type: deltaType } });
    return type === "tool_use" ? event.delta.partial_json : event.delta.text;
  }).join("");
  return type === "tool_use"
    ? { ...open.content_block, input: JSON.parse(value) }
    : { ...open.content_block, text: value };
}

test("Claude Desktop /v1/messages rejects a missing bearer key before dispatch", async () => {
  const before = (await upstreamCalls()).length;
  const response = await postMessages(desktopModelEntry("opencode-zen/fixture-messages").name, false, firstTurn);
  await response.text();
  expect(response.status).toBe(401);
  expect(await upstreamCalls()).toHaveLength(before);
});

test("Desktop wire names are client-scoped and round-trip exact routes", () => {
  const desktop = new Request("http://localhost/v1/messages", { headers: { "X-Styx-Client": "claude-desktop" } });
  const other = new Request(desktop.url);
  const ids = ["codex/gpt-6.3-astra", "agy/gemini-4-argon", "Team A", "team A", "vendor/Org/模型-2", "Team [1m]"];
  const names = new Set<string>();
  for (const id of ids) {
    const entry = desktopModelEntry(id);
    expect(entry.labelOverride).toBe(id);
    expect(entry.name).toStartWith("styx-claude-desktop-v1:");
    expect(comboNameSchema.safeParse(entry.name).success).toBe(false);
    names.add(entry.name);
    const body = { model: entry.name };
    expect(restoreDesktopModel(other, body)).toBe(true);
    expect(body.model).toBe(entry.name);
    expect(restoreDesktopModel(desktop, body)).toBe(true);
    expect(body.model).toBe(id);
  }
  expect(names.size).toBe(ids.length);
  const literal = { model: "styx-claude-desktop-v1-5465616d" };
  expect(comboNameSchema.safeParse(literal.model).success).toBe(true);
  expect(restoreDesktopModel(desktop, literal)).toBe(true);
  expect(literal.model).toBe("styx-claude-desktop-v1-5465616d");
  const pinned = { model: desktopModelEntry(literal.model).name };
  expect(restoreDesktopModel(desktop, pinned)).toBe(true);
  expect(pinned).toEqual(literal);
  expect(desktopModelEntry("vendor/Org/claude-sonnet-4-6")).toEqual({ name: "vendor/Org/claude-sonnet-4-6" });
});

test("malformed aliases and denied targets fail before dispatch, including token counts", async () => {
  const before = (await upstreamCalls()).length;
  const target = "opencode-zen/fixture-responses";
  const wire = desktopModelEntry(target).name;
  const limited = await createApiKey("limited", "fixture");
  await updateApiKeyPermissions(limited.id, { blockedModels: [target] });
  for (const count of [false, true]) {
    for (const bad of ["", "a", "zz", "ff", "00", "61".repeat(513), Buffer.from(wire).toString("hex")]) {
      const response = await postMessages(`styx-claude-desktop-v1:${bad}`, false, firstTurn, key, { count });
      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain("Invalid Desktop routing ID");
    }
    const denied = await postMessages(wire, false, firstTurn, limited.key, { count });
    expect([400, 403]).toContain(denied.status);
    expect(JSON.stringify(await denied.json())).toContain(target);
  }
  expect(await upstreamCalls()).toHaveLength(before);
}, 15_000);

test("Desktop discovery routes an allowed combo and rejects the same pin for another key", async () => {
  const allowed = await createApiKey("combo-allowed", "fixture");
  await updateApiKeyPermissions(allowed.id, { allowedCombos: ["combo/Team Router"] });
  const limited = await createApiKey("combo-denied", "fixture");
  await updateApiKeyPermissions(limited.id, { allowedCombos: ["combo/Other"] });
  const response = await fetch(`${server.base}/v1/models`, {
    headers: { authorization: `Bearer ${allowed.key}`, "X-Styx-Client": "claude-desktop" },
  });
  expect(response.status).toBe(200);
  const row = (await response.json()).data.find(entry => entry.display_name === "Team Router");
  expect(row?.id).toBe(desktopModelEntry("Team Router").name);
  const before = (await upstreamCalls()).length;
  const denied = await postMessages(row.id, false, firstTurn, limited.key);
  expect(denied.status).toBe(403);
  expect(await upstreamCalls()).toHaveLength(before);
  const message = await postMessages(row.id, false, firstTurn, allowed.key);
  expect(await readBlock(message, false, "tool_use")).toMatchObject({ name: "read_file" });
  expect((await upstreamCalls()).slice(before).map(call => call.model)).toEqual(["fixture-responses"]);
}, 20_000);

test("review context is not dispatched to protocols that cannot carry it", async () => {
  const before = (await upstreamCalls()).length;
  for (const model of ["fixture-responses", "fixture-gemini"] as const) {
    const id = `opencode-zen/${model}`;
    for (const wire of [id, desktopModelEntry(id).name]) {
      const response = await postMessages(wire, false, firstTurn, key, { review: true });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "unsupported_safeguards" } });
    }
  }
  expect(await upstreamCalls()).toHaveLength(before);
}, 20_000);

for (const model of models) {
  for (const stream of [false, true]) {
    test(`Claude Desktop /v1/messages: ${model} tool round trip (${stream ? "split SSE" : "JSON"})`, async () => {
      const before = (await upstreamCalls()).length;
      const wire = desktopModelEntry(`opencode-zen/${model}`).name;
      const tool = await readBlock(await postMessages(wire, stream, firstTurn, key), stream, "tool_use");
      expect(tool.name).toBe("read_file");
      expect(tool.input).toEqual({ path: "fixture" });
      expect(tool.id).toMatch(/\S/);
      if (model !== "fixture-gemini") expect(tool.id).toBe("call_fixture");

      // The fixture scans the entire history for the trigger. Replace it to avoid replaying the call.
      const result = { type: "tool_result", tool_use_id: tool.id, content: toolOutput };
      const follow = await postMessages(wire, stream, [
        { role: "user", content: "continue" },
        { role: "assistant", content: [tool] },
        { role: "user", content: [result] },
      ], key);
      expect(await readBlock(follow, stream, "text")).toMatchObject({ text: "native completion" });

      const calls = (await upstreamCalls()).slice(before);
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call).toMatchObject({ model, auth: true });
        if (stream && model === "fixture-gemini") expect(call.url).toContain(":streamGenerateContent");
        else if (stream) expect(call.body.stream).toBe(true);
      }
      const { body } = calls[1];
      if (model === "fixture-messages") {
        expect(body.messages.at(-1)).toMatchObject({ role: "user", content: [result] });
      } else if (model === "fixture-responses") {
        expect(body.input.slice(-2)).toMatchObject([
          { type: "function_call", call_id: tool.id, name: tool.name },
          { type: "function_call_output", call_id: tool.id, output: toolOutput },
        ]);
      } else {
        const { functionResponse } = body.contents.at(-1).parts[0];
        expect(functionResponse).toMatchObject({ id: tool.id, name: tool.name });
        expect(JSON.stringify(functionResponse.response)).toContain(toolOutput);
      }
    }, 30_000);
  }
}
