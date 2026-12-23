import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  DEEPSEEK_WEB_BASE,
  DeepSeekWebExecutor,
  acquireAccessToken,
  deepseekWebExecutor,
  extractUserToken,
  messagesToPrompt,
  sessionCache,
  tokenCache,
} from "../open-sse/executors/deepseek-web.ts";

const API = "https://chat.deepseek.com/api/v0";
const POW = {
  algorithm: "DeepSeekHashV1",
  challenge: "5013d0ba33b12e18f572058fd0c9bf8d0b8e1d036f9e03c340672f511630b23a",
  salt: "salt",
  signature: "sig",
  difficulty: 100,
  expire_at: 1700000000,
  expire_after: 300,
  target_path: "/api/v0/chat/completion",
};

type Call = { url: string; method: string; headers: Record<string, string>; body: any; signal: any };
let calls: Call[] = [];
let routes: Record<string, (call: Call) => Response | Promise<Response>>;
let sessions = 0;
const realFetch = globalThis.fetch;
const json = (data: unknown, status = 200) => Response.json(data, { status });
const sse = (events: unknown[], tail = "") =>
  new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("") + tail, {
    headers: { "content-type": "text/event-stream" },
  });

beforeEach(() => {
  calls = [];
  sessions = 0;
  tokenCache.clear();
  sessionCache.clear();
  routes = {
    "users/current": () => json({ code: 0, data: { biz_data: { token: "access-1" } } }),
    "chat_session/create": () => json({ code: 0, data: { biz_data: { chat_session: { id: `sess-${++sessions}` } } } }),
    "chat_session/delete": () => json({ code: 0 }),
    "chat/create_pow_challenge": () => json({ code: 0, data: { biz_data: { challenge: POW } } }),
    "chat/completion": () => sse([{ v: "hello" }, "[DONE]"]),
  };
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const call = {
      url: String(url),
      method: init.method ?? "GET",
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : undefined,
      signal: init.signal,
    };
    calls.push(call);
    const route = routes[call.url.replace(`${API}/`, "")];
    if (!route) throw new Error(`unexpected fetch ${call.url}`);
    return route(call);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
});

const paths = () => calls.map((c) => c.url.replace(`${API}/`, ""));
const run = (over: Record<string, any> = {}) =>
  new DeepSeekWebExecutor().execute({
    model: "deepseek-chat",
    body: { messages: [{ role: "user", content: "hi" }] },
    stream: false,
    credentials: { apiKey: "user-token" },
    signal: null,
    ...over,
  } as any);
const reply = async (events: unknown[], model = "deepseek-chat", tail = "") => {
  routes["chat/completion"] = () => sse(events, tail);
  const out = await run({ model });
  return (await out.response.json()).choices[0].message;
};
const streamed = async (events: unknown[], model = "deepseek-chat", tail = "") => {
  routes["chat/completion"] = () => sse(events, tail);
  const out = await run({ model, stream: true });
  const text = await out.response.text();
  expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
  return text
    .split("\n\n")
    .filter((l) => l && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
};
const deltas = (chunks: any[]) => chunks.map((c) => c.choices[0].delta);

test("public constants and instance", () => {
  expect(DEEPSEEK_WEB_BASE).toBe("https://chat.deepseek.com");
  expect(deepseekWebExecutor).toBeInstanceOf(DeepSeekWebExecutor);
});

test("user token extraction", () => {
  expect(extractUserToken({ apiKey: "raw" })).toBe("raw");
  expect(extractUserToken({ accessToken: "acc" })).toBe("acc");
  expect(extractUserToken({ apiKey: "a", accessToken: "b" })).toBe("a");
  expect(extractUserToken({ apiKey: '{"value":"inner","x":1}' })).toBe("inner");
  expect(extractUserToken({ apiKey: '{"value":5}' })).toBe('{"value":5}');
  expect(extractUserToken({ apiKey: "null" })).toBe("null");
  expect(extractUserToken({ apiKey: "" })).toBeNull();
  expect(extractUserToken({ apiKey: 5 })).toBeNull();
  expect(extractUserToken({})).toBeNull();
});

test("access token request, caching for one hour, then refresh", async () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  expect(await acquireAccessToken("u")).toBe("access-1");
  expect(calls[0].url).toBe(`${API}/users/current`);
  expect(calls[0].method).toBe("GET");
  expect(calls[0].headers).toMatchObject({
    Authorization: "Bearer u",
    Origin: DEEPSEEK_WEB_BASE,
    Referer: `${DEEPSEEK_WEB_BASE}/`,
    "X-Client-Platform": "web",
    "X-Client-Version": "2.0.0",
    "X-Client-Bundle-Id": "com.deepseek.chat",
    "X-Client-Locale": "en-US",
  });
  expect(tokenCache.get("u")).toEqual({ accessToken: "access-1", expiresAt: 1767225600 + 3600 });
  setSystemTime(new Date("2026-01-01T00:59:59Z"));
  await acquireAccessToken("u");
  expect(calls.length).toBe(1);
  setSystemTime(new Date("2026-01-01T01:00:00Z"));
  await acquireAccessToken("u");
  expect(calls.length).toBe(2);
});

test("top-level biz_data is accepted", async () => {
  routes["users/current"] = () => json({ biz_data: { token: "top" } });
  expect(await acquireAccessToken("u")).toBe("top");
});

test("access token failures", async () => {
  const cases: Array<[() => Response, string]> = [
    [() => json({}, 401), "invalid or expired"],
    [() => json({}, 403), "invalid or expired"],
    [() => json({}, 500), "HTTP 500"],
    [() => json({ code: 7, msg: "bad-msg" }), "bad-msg"],
    [() => json({ code: 7, data: { biz_msg: "biz-msg" } }), "biz-msg"],
    [() => json({ code: 7 }), "7"],
    [() => json({ code: 0, msg: "nothing-here", data: {} }), "nothing-here"],
    [() => json({ code: 0 }), "Unknown error"],
  ];
  for (const [route, message] of cases) {
    routes["users/current"] = route;
    await expect(acquireAccessToken("u")).rejects.toThrow(message);
    expect(tokenCache.has("u")).toBe(false);
  }
});

test("token cache holds at most 100 entries and drops the oldest", async () => {
  for (let i = 0; i < 101; i++) await acquireAccessToken(`u${i}`);
  expect(tokenCache.size).toBe(100);
  expect(tokenCache.has("u0")).toBe(false);
  expect(tokenCache.has("u1")).toBe(true);
  expect(tokenCache.has("u100")).toBe(true);
});

test("testConnection reports token acquisition", async () => {
  expect(await deepseekWebExecutor.testConnection({ apiKey: "u" })).toBe(true);
  expect(await deepseekWebExecutor.testConnection({})).toBe(false);
  routes["users/current"] = () => json({}, 401);
  expect(await deepseekWebExecutor.testConnection({ apiKey: "other" })).toBe(false);
});

test("missing credentials give a 400 without network", async () => {
  const body = { messages: [] };
  const out = await run({ credentials: {}, body });
  expect(out.response.status).toBe(400);
  expect((await out.response.json()).error).toMatchObject({ type: "upstream_error", code: "HTTP_400" });
  expect(out.url).toBe(`${API}/chat/completion`);
  expect(out.headers).toEqual({});
  expect(out.transformedBody).toBe(body);
  expect(calls).toEqual([]);
});

test("request sequence, bodies and PoW header", async () => {
  const out = await run();
  await Bun.sleep(5);
  expect(paths()).toEqual([
    "users/current",
    "chat_session/create",
    "chat/create_pow_challenge",
    "chat/completion",
    "chat_session/delete",
  ]);
  const [, create, pow, completion, del] = calls;
  expect(create.method).toBe("POST");
  expect(create.body).toEqual({});
  expect(create.headers.Authorization).toBe("Bearer access-1");
  expect(create.headers.Cookie).toMatch(
    /^intercom-HWWAFSESTIME=\d+; HWWAFSESID=[0-9a-f]{18}; Hm_lvt_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}=\d+; _frid=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  expect(pow.body).toEqual({ target_path: "/api/v0/chat/completion" });
  expect(pow.headers.Authorization).toBe("Bearer access-1");
  expect(completion.body).toEqual({
    chat_session_id: "sess-1",
    parent_message_id: null,
    model_type: "default",
    prompt: "hi",
    ref_file_ids: [],
    thinking_enabled: false,
    search_enabled: false,
    preempt: false,
  });
  expect(completion.headers["Content-Type"]).toBe("application/json");
  expect(completion.headers.Authorization).toBe("Bearer access-1");
  expect(completion.headers.Cookie).toContain("HWWAFSESID=");
  expect(completion.headers["X-Client-Timezone-Offset"]).toBe(String(new Date().getTimezoneOffset() * -60));
  expect(JSON.parse(Buffer.from(completion.headers["X-Ds-Pow-Response"], "base64").toString())).toEqual({
    algorithm: "DeepSeekHashV1",
    challenge: POW.challenge,
    salt: "salt",
    answer: 7,
    signature: "sig",
    target_path: POW.target_path,
  });
  expect(del.body).toEqual({ chat_session_id: "sess-1" });
  expect(out.transformedBody).toEqual(completion.body);
  expect(out.headers).toEqual(completion.headers);
});

test("model name and body flags choose model type, thinking and search", async () => {
  const cases: Array<[string, object, string, boolean, boolean]> = [
    ["deepseek-chat", {}, "default", false, false],
    ["DeepSeek-Pro", {}, "expert", false, false],
    ["deepseek-expert", {}, "expert", false, false],
    ["deepseek-r1", {}, "default", true, false],
    ["deepseek-THINK", {}, "default", true, false],
    ["deepseek-reasoner", {}, "default", true, false],
    ["deepseek-search", {}, "default", false, true],
    ["deepseek-fold", {}, "default", false, false],
    ["deepseek-pro-think-search", {}, "expert", true, true],
    ["m", { thinking_enabled: true }, "default", true, false],
    ["m", { thinking: true }, "default", true, false],
    ["m", { reasoning_effort: "low" }, "default", true, false],
    ["m", { thinking: { type: "enabled" }, thinking_enabled: "true" }, "default", false, false],
    ["m", { search_enabled: true }, "default", false, true],
    ["m", { search: true }, "default", false, true],
    ["m", { web_search: true }, "default", false, true],
    ["m", { web_search: "yes" }, "default", false, false],
  ];
  for (const [model, extra, type, thinking, search] of cases) {
    const out = await run({ model, body: { messages: [{ role: "user", content: "q" }], ...extra } });
    expect(out.transformedBody).toMatchObject({ model_type: type, thinking_enabled: thinking, search_enabled: search });
  }
});

test("file ids are forwarded", async () => {
  const out = await run({ body: { messages: [{ role: "user", content: "q" }], ref_file_ids: ["f1"] } });
  expect((out.transformedBody as any).ref_file_ids).toEqual(["f1"]);
});

test("plain prompt construction", () => {
  expect(messagesToPrompt([])).toBe("");
  expect(messagesToPrompt([{ role: "system", content: "S" }, { role: "user", content: "U" }])).toBe("S\n\nU");
  expect(
    messagesToPrompt([
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three ![x](http://y)" },
    ])
  ).toBe("User: one\n\nAssistant: two\n\nUser: three ");
});

test("persistent sessions are reused and not deleted; stale ones are replaced once", async () => {
  const credentials = { apiKey: "u", providerSpecificData: { persistSession: true } };
  await run({ credentials });
  await run({ credentials });
  await Bun.sleep(5);
  expect(paths().filter((p) => p === "chat_session/create").length).toBe(1);
  expect(paths()).not.toContain("chat_session/delete");
  expect(sessionCache.get("u")?.sessionId).toBe("sess-1");

  let n = 0;
  routes["chat/completion"] = () => (n++ === 0 ? json({}, 500) : sse([{ v: "ok" }]));
  calls = [];
  const out = await run({ credentials });
  expect(out.response.status).toBe(200);
  expect(paths()).toEqual([
    "chat/create_pow_challenge",
    "chat/completion",
    "chat_session/create",
    "chat/create_pow_challenge",
    "chat/completion",
  ]);
  expect(sessionCache.get("u")?.sessionId).toBe("sess-2");
});

test("upstream HTTP errors keep the status, drop caches and delete the session", async () => {
  for (const [status, expectCached] of [[401, false], [403, false], [429, true], [500, true]] as const) {
    tokenCache.clear();
    calls = [];
    routes["chat/completion"] = () => new Response("no", { status });
    const out = await run();
    await Bun.sleep(5);
    expect(out.response.status).toBe(status);
    const { error } = await out.response.json();
    expect(error.code).toBe(`HTTP_${status}`);
    expect(error.message.length).toBeGreaterThan(0);
    expect(tokenCache.has("user-token")).toBe(expectCached);
    expect(paths().at(-1)).toBe("chat_session/delete");
    expect(out.transformedBody).toHaveProperty("chat_session_id");
  }
  routes["chat/completion"] = () => json({ code: 123, msg: "boom" }, 500);
  const out = await run();
  expect((await out.response.json()).error.message).toBe("DeepSeek error 123: boom");
});

test("error codes inside a 200 JSON reply are mapped to statuses", async () => {
  const cases: Array<[any, number, string, boolean]> = [
    [{ code: 40003, msg: "expired" }, 401, "DeepSeek error 40003: expired", false],
    [{ code: 40002, msg: "slow" }, 429, "DeepSeek error 40002: slow", true],
    [{ code: 9, data: { biz_msg: "biz" } }, 502, "DeepSeek error 9: biz", true],
    [{ code: 9 }, 502, "DeepSeek error 9: DeepSeek error 9", true],
  ];
  for (const [payload, status, message, cached] of cases) {
    tokenCache.clear();
    calls = [];
    routes["chat/completion"] = () => json(payload);
    const out = await run({ stream: true });
    await Bun.sleep(5);
    expect(out.response.status).toBe(status);
    expect((await out.response.json()).error).toEqual({ message, type: "upstream_error", code: payload.code });
    expect(tokenCache.has("user-token")).toBe(cached);
    expect(paths().at(-1)).toBe("chat_session/delete");
  }
  for (const payload of [{ code: 0, data: 1 }, { code: "40003" }]) {
    routes["chat/completion"] = () => json(payload);
    const out = await run();
    expect(out.response.status).toBe(200);
    expect(await out.response.json()).toEqual(payload as any);
  }
});

test("setup failures become 502, aborts become 499", async () => {
  const failures: Array<[string, () => Response, string]> = [
    ["chat_session/create", () => json({}, 500), "500"],
    ["chat_session/create", () => json({ code: 5 }), "5"],
    ["chat/create_pow_challenge", () => json({}, 503), "503"],
    ["chat/create_pow_challenge", () => json({ code: 6 }), "6"],
    ["chat/create_pow_challenge", () => json({ biz_data: { challenge: { ...POW, difficulty: 3 } } }), "PoW"],
  ];
  for (const [path, route, message] of failures) {
    const previous = routes[path];
    routes[path] = route;
    const out = await run();
    expect(out.response.status).toBe(502);
    expect((await out.response.json()).error.message).toContain(message);
    expect(out.headers).toEqual({});
    routes[path] = previous;
  }
  routes["chat/completion"] = () => {
    throw new DOMException("stop", "AbortError");
  };
  expect((await run()).response.status).toBe(499);
});

test("top-level biz_data works for session and challenge", async () => {
  routes["chat_session/create"] = () => json({ biz_data: { chat_session: { id: "flat" } } });
  routes["chat/create_pow_challenge"] = () => json({ biz_data: { challenge: POW } });
  expect((await run()).transformedBody).toMatchObject({ chat_session_id: "flat" });
});

test("abort signal is passed to setup and completion requests", async () => {
  const signal = new AbortController().signal;
  await run({ signal });
  for (const c of calls.slice(0, 4)) expect(c.signal).toBe(signal);
});

const search = [
  { p: "response/search_status", v: "SEARCHING" },
  { p: "response/search_results", v: [{ title: "A", url: "https://a" }, { title: "B", url: "https://b" }] },
  { p: "response/search_results", o: "BATCH", v: [{ p: "1/cite_index", v: 1 }, { p: "0/cite_index", v: 2 }, { p: "9/cite_index", v: 3 }, { p: "0/title", v: "no" }] },
];
const citations = "[1]: [B](https://b)\n[2]: [A](https://a)";

// every event shape, with the text each one contributes
const shapes: unknown[] = [
  { v: { response: { thinking_enabled: true, fragments: [{ content: "t1" }] } } },
  { v: "t2" },
  { p: "response/fragments", o: "APPEND", v: [{ type: "ANSWER", content: "c1" }] },
  { v: "c2" },
  { p: "response/fragments", v: { type: "think", content: "t3" } },
  { p: "response/fragments", v: { type: "RESPONSE", content: "" } },
  { v: "c3" },
  { v: { response: { thinking_enabled: false, fragments: [{ type: "THINK", content: "t4" }] } } },
  { p: "response", v: [{ p: "response", v: { thinking_enabled: true } }] },
  { v: "t5" },
  { v: { response: { thinking_enabled: false } } },
  { p: "response", o: "BATCH", v: [{ p: "x", v: [{ content: "c4" }, {}, { content: "c5" }] }] },
  { p: "other", v: [{ v: [{ content: "ignored" }] }] },
  "not json",
  { v: 5 },
  { p: "response/search_status", v: "ignored" },
];

test("non-stream parsing of all event shapes", async () => {
  expect(await reply(shapes)).toEqual({ role: "assistant", content: "c1c2c3c4c5", reasoning_content: "t1t2t3t4t5" });
});

test("stream parsing of all event shapes", async () => {
  const chunks = await streamed(shapes);
  expect(deltas(chunks)).toEqual([
    { role: "assistant", content: "" },
    { reasoning_content: "t1" },
    { reasoning_content: "t2" },
    { content: "c1" },
    { content: "c2" },
    { reasoning_content: "t3" },
    { content: "c3" },
    { reasoning_content: "t4" },
    { reasoning_content: "t5" },
    { content: "c4c5" },
    {},
  ]);
  expect(chunks.map((c) => c.choices[0].finish_reason)).toEqual([...Array(10).fill(null), "stop"]);
  expect(chunks[0]).toMatchObject({ object: "chat.completion.chunk", model: "deepseek-chat" });
  expect(chunks[0].id).toStartWith("chatcmpl-");
  expect(new Set(chunks.map((c) => c.id)).size).toBe(1);
});

test("text with no announced phase follows the model flags", async () => {
  expect(await reply([{ v: "x" }], "deepseek-r1")).toEqual({ role: "assistant", content: "", reasoning_content: "x" });
  expect(await reply([{ v: "x" }], "deepseek-search")).toEqual({ role: "assistant", content: "x" });
  expect(deltas(await streamed([{ v: "x" }], "deepseek-r1"))[1]).toEqual({ reasoning_content: "x" });
});

test("data lines without a space and split network chunks are handled", async () => {
  const text = 'data:{"v":"a"}\n\nevent: x\ndata: {"v":"b"}\n';
  routes["chat/completion"] = () => {
    const bytes = new TextEncoder().encode(text);
    return new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } }
    );
  };
  expect((await (await run()).response.json()).choices[0].message.content).toBe("ab");
});

test("search results become trailing citations", async () => {
  const events = [...search, { v: "see [citation:1]" }, { v: "FINISHED" }];
  expect((await reply(events, "deepseek-search")).content).toBe(`see [1]\n\n${citations}`);
  expect((await reply(events, "deepseek-search-silent")).content).toBe("see ");
  expect(deltas(await streamed(events, "deepseek-search"))).toEqual([
    { role: "assistant", content: "" },
    { content: "see [1]" },
    { content: `\n\n${citations}` },
    {},
  ]);
});

test("a second non-batch result list replaces the first", async () => {
  const events = [
    { p: "response/search_results", v: [{ cite_index: 1, title: "old", url: "u" }] },
    { p: "response/search_results", v: [{ cite_index: 2, title: "new", url: "v" }] },
  ];
  expect((await reply(events)).content).toBe("\n\n[2]: [new](v)");
  expect(deltas(await streamed(events))).toEqual([{ role: "assistant", content: "" }, { content: "\n\n[2]: [new](v)" }, {}]);
});

test("empty upstream stream still produces a well formed ending", async () => {
  expect(deltas(await streamed([]))).toEqual([{ role: "assistant", content: "" }, {}]);
});

test("stream ignores events after [DONE]", async () => {
  expect(deltas(await streamed([{ v: "a" }, "[DONE]", { v: "b" }])).map((d) => d.content)).toEqual(["", "a", undefined]);
});

test("FINISHED status closes an open upstream body after a drain window that keeps late results", async () => {
  routes["chat/completion"] = () =>
    new Response(
      new ReadableStream({
        start(c) {
          const send = (e: unknown) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n`));
          send({ v: "a" });
          send({ p: "response/status", v: "FINISHED" });
          setTimeout(() => send({ p: "response/search_results", v: [] }), 50);
          setTimeout(() => {
            send({ p: "response/status", v: "x" });
            send({ v: "late" });
          }, 100);
        },
      }),
      { headers: { "content-type": "text/event-stream" } }
    );
  const started = Date.now();
  const out = await run({ stream: true });
  const text = await out.response.text();
  expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
  expect(text).toContain('"late"');
  expect(Date.now() - started).toBeGreaterThanOrEqual(700);
  expect(Date.now() - started).toBeLessThan(3000);
});

test("stream response headers and session cleanup after consumption", async () => {
  const out = await run({ stream: true });
  expect(out.response.headers.get("content-type")).toBe("text/event-stream");
  expect(out.response.headers.get("cache-control")).toBe("no-cache");
  await out.response.text();
  await Bun.sleep(5);
  expect(paths().at(-1)).toBe("chat_session/delete");
});

test("non-stream envelope", async () => {
  const body = await (await run()).response.json();
  expect(body).toMatchObject({
    object: "chat.completion",
    model: "deepseek-chat",
    choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
});

test("tool requests yield tool_calls in both modes", async () => {
  const body = {
    messages: [{ role: "user", content: "weather?" }],
    tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }],
  };
  routes["chat/completion"] = () => sse([{ v: '<tool>{"name":"get_weather","arguments":{"city":"Riga"}}</tool>' }]);
  const out = await run({ body });
  const choice = (await out.response.json()).choices[0];
  expect(choice.finish_reason).toBe("tool_calls");
  expect(choice.message.content).toBeNull();
  expect(choice.message.tool_calls[0].function.name).toBe("get_weather");
  expect(JSON.parse(choice.message.tool_calls[0].function.arguments)).toEqual({ city: "Riga" });
  expect((out.transformedBody as any).prompt).toContain("get_weather");

  const s = await run({ body, stream: true });
  const text = await s.response.text();
  expect(text).toContain('"tool_calls"');
  expect(text).toContain('"finish_reason":"tool_calls"');
  expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
});
