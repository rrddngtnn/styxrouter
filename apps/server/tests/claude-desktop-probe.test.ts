import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { afterAll, beforeAll, expect, test } from "bun:test";

const originalFetch = globalThis.fetch;
const model = "claude-haiku-5-5";
const calls: Record<string, unknown>[] = [];
let router: typeof import("../server/styx").default;
let key: string;
let upstream: "json" | "sse" | "split" | "mixed" = "json";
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
    if (upstream === "json") return Response.json(truncated);
    const frames = [start, delta, stop];
    if (upstream === "mixed") frames.splice(2, 0, failure);
    return eventResponse(upstream === "sse" ? [frames.join("")] : frames);
  }) as typeof fetch;
  const { createProviderConnection } = await import("../src/lib/db/providers");
  const { createApiKey } = await import("../src/lib/db/apiKeys");
  const { updateSettings } = await import("../src/lib/db/settings");
  // An invalid response cools down the only fixture account. Don't wait for
  // account rotation when exercising the parser's rejection path.
  await updateSettings({ requestRetry: 0 });
  await createProviderConnection({ provider: "claude", authType: "oauth", name: "Desktop probe fixture",
    accessToken: "fixture-only", isActive: true, expiresAt: new Date(Date.now() + 3600000).toISOString() });
  key = (await createApiKey("Desktop probe fixture", "test-machine")).key;
  router = (await import("../server/styx")).default;
}, 45000);

afterAll(() => { globalThis.fetch = originalFetch; });

const frame = (type: string, fields: object = {}) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
const start = frame("message_start", { message: {
  ...truncated, stop_reason: null, usage: { input_tokens: 33, output_tokens: 0 },
} });
const delta = frame("message_delta", { delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 1 } });
const stop = frame("message_stop");
const failure = frame("error", { error: { type: "overloaded_error", message: "fixture upstream error" } });

function eventResponse(chunks: string[]) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

function checkGateway() {
  return router.fetch(new Request("http://localhost/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}`,
      "x-styx-client": "claude-desktop", "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: `claude/${model}`, max_tokens: 1, messages: [{ role: "user", content: "." }] }),
  }));
}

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
  for (const mode of ["json", "sse"] as const) {
    upstream = mode;
    const before = calls.length;
    const response = await checkGateway();
    const result = await response.json();
    expect({ status: response.status, result }).toMatchObject({ status: 200, result: {
      id: truncated.id, type: "message", role: "assistant", content: [], stop_reason: "max_tokens", usage: { output_tokens: 1 },
    } });
    expect(calls.slice(before)).toEqual([expect.objectContaining({ model, max_tokens: 1 })]);
  }
}, 30000);

test("forced upstream streaming reads the next chunk for the real stop or a late error", async () => {
  const { REGISTRY } = await import("../open-sse/config/providerRegistry");
  const original = REGISTRY.claude;
  REGISTRY.claude = { ...original, forceStream: true };
  try {
    upstream = "split";
    const before = calls.length;
    const ok = await checkGateway();
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ id: truncated.id, content: [], stop_reason: "max_tokens" });
    expect(calls).toHaveLength(before + 1);
    upstream = "mixed";
    const res = await checkGateway();
    expect(res.status).toBe(502);
    expect((await res.json()).error.message).toContain("Incomplete or failed Messages stream");
    expect(calls.length).toBeGreaterThan(before + 1);
  } finally {
    REGISTRY.claude = original;
  }
}, 30000);

test("probe SSE requires a real assistant identity and checks the chunk following a terminal delta", async () => {
  const { parseNonStreamingResponseBody } = await import("../open-sse/handlers/chatCore/nonStreamingResponseParse");
  const parse = (chunks: string[]) => parseNonStreamingResponseBody({
    providerResponse: eventResponse(chunks),
    upstreamStream: true, desktopProbe: true, providerHeaders: {}, finalBody: { max_tokens: 1 },
    targetFormat: "claude", model,
  });
  expect((await parse([start, frame("ping"), delta, stop])).kind).toBe("ok");
  for (const chunks of [
    [delta, stop], [start, delta], [start, failure, delta, stop], [start, delta, failure, stop], [start, start, delta, stop],
    [start, "event: error\ndata: not-json\n\n", delta, stop],
    [frame("message_start", { message: { ...truncated, id: undefined } }), delta, stop],
    [frame("message_start", { message: { ...truncated, role: undefined } }), delta, stop],
  ]) expect((await parse(chunks)).kind).toBe("invalid_sse");
});
