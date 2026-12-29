import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { afterAll, beforeAll, expect, test } from "bun:test";

const originalFetch = globalThis.fetch;
const model = "claude-haiku-5-5";
const calls: Record<string, unknown>[] = [];
let router: typeof import("../server/styx").default;
let key: string;
let buffered = false;
const truncated = {
  id: "msg_truncated", type: "message", role: "assistant", model, content: [],
  stop_reason: "max_tokens", stop_sequence: null, usage: { input_tokens: 33, output_tokens: 1 },
};

beforeAll(async () => {
  globalThis.fetch = (async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (req.method !== "POST" || url.origin !== "https://api.anthropic.com" || url.pathname !== "/v1/messages") {
      throw new Error("Unexpected outbound request");
    }
    calls.push(await req.json());
    if (!buffered) return Response.json(truncated);
    const frames = [
      { type: "message_start", message: { ...truncated, stop_reason: null, usage: { input_tokens: 33, output_tokens: 0 } } },
      { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ];
    return new Response(frames.map(f => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join(""), {
      headers: { "Content-Type": "text/event-stream" },
    });
  }) as typeof fetch;
  const { createProviderConnection } = await import("../src/lib/db/providers");
  const { createApiKey } = await import("../src/lib/db/apiKeys");
  await createProviderConnection({ provider: "claude", authType: "oauth", name: "Desktop probe fixture",
    accessToken: "fixture-only", isActive: true, expiresAt: new Date(Date.now() + 3600000).toISOString() });
  key = (await createApiKey("Desktop probe fixture", "test-machine")).key;
  router = (await import("../server/styx")).default;
}, 45000);

afterAll(() => { globalThis.fetch = originalFetch; });

test("ordinary chats, tool reviews and missing usage remain subject to empty-output checks", async () => {
  const { detectMalformedNonStream } = await import("../open-sse/utils/diagnostics");
  const { resolveChatCoreRequestFormat } = await import("../open-sse/handlers/chatCore/requestFormat");
  const probe = { model, max_tokens: 1, messages: [{ role: "user", content: "." }] };
  const classify = (extra: Record<string, unknown>, headers: Record<string, string> = {}) =>
    resolveChatCoreRequestFormat({
      body: { ...probe, ...extra }, provider: "claude", userAgent: null,
      clientRawRequest: { endpoint: "/v1/messages", headers: { "x-styx-client": "claude-desktop", ...headers } },
    }).desktopProbe;
  expect(classify({})).toBe(true);
  expect(classify({}, { "x-styx-client": "other" })).toBe(false);
  expect(classify({}, { "anthropic-beta": "dangerous-tool-use-2026-09-03" })).toBe(false);
  for (const fields of [{ safeguards: {} }, { max_tokens: 2 }, { tools: [] }, { system: "review" },
    { messages: [{ role: "user", content: "hello" }] }]) expect(classify(fields)).toBe(false);
  expect(detectMalformedNonStream(truncated)).toBe("empty_choices");
  for (const fields of [{ stop_reason: "end_turn" }, { stop_reason: "tool_use" }, { usage: null },
    { usage: { output_tokens: 0 } }, { error: {} }, { id: "" }, { role: "user" },
    { content: [null] }, { content: [{ type: "text", text: "(empty response)" }] }]) {
    expect(detectMalformedNonStream({ ...truncated, ...fields }, true)).toBe("empty_choices");
  }
});

test("Desktop connectivity check relays the native one-token stop without a retry or invented text", async () => {
  for (const sse of [false, true]) {
    buffered = sse;
    const before = calls.length;
    const response = await router.fetch(new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`,
        "x-styx-client": "claude-desktop", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: `claude/${model}`, max_tokens: 1, messages: [{ role: "user", content: "." }] }),
    }));
    const result = await response.json();
    expect({ status: response.status, result }).toMatchObject({ status: 200, result: {
      id: truncated.id, type: "message", role: "assistant", content: [], stop_reason: "max_tokens", usage: { output_tokens: 1 },
    } });
    expect(calls.slice(before)).toEqual([expect.objectContaining({ model, max_tokens: 1 })]);
  }
}, 30000);
