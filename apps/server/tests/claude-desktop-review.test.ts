import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { afterAll, beforeAll, expect, test } from "bun:test";

const review = "dangerous-tool-use-2026-09-03";
const perTurn = "per-turn-control-2026-07-01";
const search = "tool-search-tool-2025-10-19";
const betas = [review, perTurn, search, review, "unknown-fixture-beta"].join(", ");
const model = "claude-sonnet-4.6";
const safeguards = { future_field: { rules: ["private-fixture-rule"], enabled: true } };
const block = { type: "tool_use", id: "toolu_Fixture_123", name: "read_file", input: { path: "fixture" } };
// Opaque test data, not a guessed provider verdict schema. Never execute the tool.
const results = { [block.id]: { decision: "block", fixture_extension: [1, 2] } };
const calls: { body: Record<string, unknown>; beta: string[]; authenticated: boolean }[] = [];
const originalFetch = globalThis.fetch;
let router: typeof import("../server/styx").default;
let key: string;
let reply: "json" | "sse" | "reject" | "plain" = "json";

function upstreamSse() {
  const frames = [
    { type: "message_start", message: { id: "msg_fixture", model, type: "message", role: "assistant", content: [], usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { ...block, input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use", safeguard_results: results }, usage: { output_tokens: 8 } },
    { type: "message_stop" },
  ];
  return new Response(frames.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

beforeAll(async () => {
  // Intercept before importing the router: the transport captures fetch on import.
  globalThis.fetch = (async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (req.method !== "POST" || url.origin !== "https://api.anthropic.com" || url.pathname !== "/v1/messages") {
      throw new Error("Unexpected outbound request");
    }
    const body = await req.json() as Record<string, unknown>;
    const beta = (req.headers.get("anthropic-beta") || "").split(",").map(s => s.trim());
    calls.push({ body, beta, authenticated: req.headers.get("x-api-key") === "fixture-upstream" && !req.headers.has("authorization") });
    if (reply === "reject") return Response.json({ type: "error", error: {
      type: "invalid_request_error", message: "Unsupported parameter: safeguards",
    } }, { status: 400 });
    if (reply === "sse") return upstreamSse();
    return Response.json({
      type: "message", id: "msg_fixture", model, role: "assistant", usage: { input_tokens: 3, output_tokens: 8 },
      ...(reply === "plain" ? { content: [{ type: "text", text: "upstream fixture" }], stop_reason: "end_turn" }
        : { content: [block], stop_reason: "tool_use", safeguard_results: results }),
    });
  }) as typeof fetch;
  const { createProviderConnection } = await import("../src/lib/db/providers");
  const { createApiKey } = await import("../src/lib/db/apiKeys");
  const { updateSettings } = await import("../src/lib/db/settings");
  await updateSettings({ semanticCacheEnabled: true, claudeClassifierCompat: "always" });
  await createProviderConnection({ provider: "anthropic", authType: "apikey", name: "Review fixture", apiKey: "fixture-upstream", isActive: true });
  key = (await createApiKey("Review fixture", "test-machine")).key;
  router = (await import("../server/styx")).default;
}, 45_000);
afterAll(() => { globalThis.fetch = originalFetch; });

function send(fields: Record<string, unknown>, headers: Record<string, string> = {}) {
  return router.fetch(new Request("http://localhost/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01", ...headers },
    body: JSON.stringify({
      model: `anthropic/${model}`, messages: [{ role: "user", content: "test turn" }],
      max_tokens: 64, temperature: 0, stream: false, tools: [{ name: block.name, input_schema: { type: "object" } }], ...fields,
    }),
  }));
}

const desktop = { "X-Styx-Client": "claude-desktop" };
const reviewed = { ...desktop, "Anthropic-Beta": betas, "Idempotency-Key": "fixture-same-turn" };

test("native Messages keeps opaque review inputs, tool IDs and verdicts for JSON, buffered SSE and direct SSE", async () => {
  const before = calls.length;
  for (const mode of ["json", "buffered", "stream"] as const) {
    reply = mode === "json" ? "json" : "sse";
    const res = await send({ safeguards, stream: mode === "stream" }, reviewed);
    const wire = await res.text();
    expect({ status: res.status, wire }).toMatchObject({ status: 200 });
    if (mode === "stream") {
      const events = wire.split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
      expect(events.find(e => e.type === "content_block_start").content_block.id).toBe(block.id);
      expect(events.find(e => e.type === "message_delta").delta.safeguard_results).toEqual(results);
    } else {
      expect(JSON.parse(wire)).toMatchObject({ type: "message", content: [block], stop_reason: "tool_use", safeguard_results: results });
    }
  }
  expect(calls.length - before).toBe(3);
  for (const call of calls.slice(before)) {
    expect(call.authenticated).toBe(true);
    expect(call.body.safeguards).toEqual(safeguards);
    for (const value of [review, perTurn, search]) expect(call.beta.filter(t => t === value)).toHaveLength(1);
    expect(call.beta).not.toContain("unknown-fixture-beta");
  }
}, 30_000);

test("a Desktop classifier goes upstream even with legacy compatibility enabled; no missing verdict is invented", async () => {
  reply = "plain";
  const before = calls.length;
  const res = await send({ system: "You are a security monitor for autonomous AI coding agents" }, desktop);
  const message = await res.json();
  expect(message).toMatchObject({ content: [{ type: "text", text: "upstream fixture" }] });
  expect(message).not.toHaveProperty("safeguard_results");
  expect(calls).toHaveLength(before + 1);
  expect(calls.at(-1)!.beta).not.toContain(review);
  expect(calls.at(-1)!.beta).not.toContain(perTurn);
});

test("a regular response cannot satisfy a review request with the same messages, even without the Desktop hint", async () => {
  reply = "plain";
  const repeated = { "Idempotency-Key": "fixture-ordinary" };
  const before = calls.length;
  for (let i = 0; i < 2; i++) {
    const res = await send({}, repeated);
    expect(await res.json()).not.toHaveProperty("safeguard_results");
  }
  expect(calls).toHaveLength(before + 1);
  reply = "json";
  for (const res of [await send({ safeguards }, repeated), await send({}, { ...repeated, "anthropic-beta": review })]) {
    expect(await res.json()).toMatchObject({ safeguard_results: results });
  }
  expect(calls).toHaveLength(before + 3);
  expect(calls.at(-2)!.body.safeguards).toEqual(safeguards);
  expect(calls.at(-1)!.beta).toContain(review);
});

test("requesting a review cannot override web tool interception policy", async () => {
  const { setInterceptionRules, deleteInterceptionRules } = await import("../src/lib/db/interceptionRules");
  const before = calls.length;
  setInterceptionRules("anthropic", { interceptFetch: true });
  try {
    const res = await send({ safeguards, tools: [{ name: "web_fetch", type: "web_fetch_20250910" }] }, reviewed);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "unsupported_safeguards" } });
    expect(calls).toHaveLength(before);
  } finally { deleteInterceptionRules("anthropic"); }
});

test("a configured block on session context stops dispatch rather than removing the requested review", async () => {
  const { setParamFilterConfig, deleteParamFilterConfig } = await import("../src/lib/db/paramFilters");
  const before = calls.length;
  setParamFilterConfig("anthropic", { block: ["safeguards"], allow: [] });
  try {
    const res = await send({ safeguards }, reviewed);
    await res.text();
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(before);
  } finally { deleteParamFilterConfig("anthropic"); }
});

test("rejection never learns to strip safeguards and retry", async () => {
  const { setParamFilterConfig, getParamFilterConfig } = await import("../src/lib/db/paramFilters");
  setParamFilterConfig("anthropic", { block: [], allow: [], autoLearn: true });
  reply = "reject";
  const before = calls.length;
  const res = await send({ safeguards }, reviewed);
  await res.text();
  expect(res.status).toBe(400);
  expect(calls).toHaveLength(before + 1);
  expect(JSON.stringify(getParamFilterConfig("anthropic"))).not.toContain("safeguards");
}, 20_000);

test("log snapshots omit session rules without changing the request", async () => {
  const { cloneBoundedForLog } = await import("../open-sse/utils/requestLogger");
  const { protectPayloadForLog } = await import("../src/lib/logPayloads");
  const body = { model, safeguards, safeguard_results: results };
  for (const copy of [cloneBoundedForLog(body), protectPayloadForLog({ body })]) {
    expect(JSON.stringify(copy)).not.toContain("private-fixture-rule");
    expect(JSON.stringify(copy)).not.toContain(block.id);
    expect(JSON.stringify(copy)).toContain(model);
  }
  expect(body.safeguards.future_field.rules[0]).toBe("private-fixture-rule");
});

test("Messages relays without configured betas and the Claude bridge retain negotiated review fields", async () => {
  const { mergeNativeMessagesBetas } = await import("../open-sse/config/anthropicHeaders");
  const { buildClaudeCodeCompatibleRequest } = await import("../open-sse/services/claudeCodeCompatible");
  const headers: Record<string, string> = {};
  mergeNativeMessagesBetas(headers, "unrelated");
  expect(headers).toEqual({});
  mergeNativeMessagesBetas(headers, betas);
  expect(headers).toEqual({ "anthropic-beta": [review, perTurn, search].join(",") });
  const claudeBody = { messages: [{ role: "user", content: "fixture" }], safeguards };
  expect(buildClaudeCodeCompatibleRequest({ model, claudeBody }).safeguards).toEqual(safeguards);
});
