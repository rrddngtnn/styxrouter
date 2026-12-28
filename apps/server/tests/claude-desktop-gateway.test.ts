import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createApiKey } from "../src/lib/db/apiKeys";
import { createProviderConnection } from "../src/lib/db/providers";
import { startTestServer } from "./helpers/start-test-server";
import { stopTestProcess } from "./helpers/stop-test-process";

const models = ["fixture-messages", "fixture-responses", "fixture-gemini"] as const;
type Model = (typeof models)[number];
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
  // Inherit the isolated runner's dotenv-free working directory and sandbox database.
  server = await startTestServer(process.execPath, {
    env: { ...process.env, STYX_DISABLE_TOKEN_HEALTHCHECK: "1", DISABLE_PROVIDER_LIMITS_AUTO_SYNC: "1" },
  }, new URL("./helpers/opencode-contract-server.ts", import.meta.url));
}, 60_000);

afterAll(() => stopTestProcess(server?.proc));

function postMessages(model: Model, stream: boolean, messages: unknown[], bearer?: string, review = false) {
  return fetch(`${server.base}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "x-styx-client": "claude-desktop",
      ...(review ? { "anthropic-beta": "dangerous-tool-use-2026-09-03" } : {}),
      "cache-control": "no-cache",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({
      model: `opencode-zen/${model}`, stream, max_tokens: 64, messages,
      ...(review ? { safeguards: { fixture: true } } : {}),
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
  const response = await postMessages("fixture-messages", false, firstTurn);
  await response.text();
  expect(response.status).toBe(401);
  expect(await upstreamCalls()).toHaveLength(before);
});

test("review context is not dispatched to protocols that cannot carry it", async () => {
  const before = (await upstreamCalls()).length;
  for (const model of ["fixture-responses", "fixture-gemini"] as const) {
    const response = await postMessages(model, false, firstTurn, key, true);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "unsupported_safeguards" } });
  }
  expect(await upstreamCalls()).toHaveLength(before);
}, 20_000);

for (const model of models) {
  for (const stream of [false, true]) {
    test(`Claude Desktop /v1/messages: ${model} tool round trip (${stream ? "split SSE" : "JSON"})`, async () => {
      const before = (await upstreamCalls()).length;
      const tool = await readBlock(await postMessages(model, stream, firstTurn, key), stream, "tool_use");
      expect(tool.name).toBe("read_file");
      expect(tool.input).toEqual({ path: "fixture" });
      expect(tool.id).toMatch(/\S/);
      if (model !== "fixture-gemini") expect(tool.id).toBe("call_fixture");

      // The fixture scans the entire history for the trigger. Replace it to avoid replaying the call.
      const result = { type: "tool_result", tool_use_id: tool.id, content: toolOutput };
      const follow = await postMessages(model, stream, [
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
