import { afterEach, expect, test } from "bun:test";
import { QwenWebExecutor } from "../open-sse/executors/qwen-web.ts";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Call = { url: string; headers: Record<string, string>; body: any };
function mockFetch(...replies: Array<Response | Error>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({
      url: String(url),
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    const reply = replies.shift()!;
    if (reply instanceof Error) throw reply;
    return reply;
  }) as typeof fetch;
  return calls;
}

const chat = () => Response.json({ success: true, data: { id: "c1" } });
function sse(...deltas: object[]) {
  const text = deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  const bytes = new TextEncoder().encode(text.join("") + "data: [DONE]\n\n");
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 9) controller.enqueue(bytes.slice(i, i + 9));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } }
  );
}
const reply = () =>
  sse(
    { phase: "think", content: "hmm" },
    { phase: "thinking_summary", content: "!" },
    { phase: "other", content: "skip" },
    { phase: "answer", content: "Hé" },
    { content: "llo" }
  );

const run = (extra: object = {}) =>
  new QwenWebExecutor().execute({
    model: "qwen-max",
    body: {
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "old" },
        { role: "assistant", content: "x" },
        { role: "user", content: [{ type: "text", text: "hi" }] },
      ],
    },
    stream: true,
    credentials: { apiKey: "cna=1; token=jwt" },
    ...extra,
  });

const chunks = async (response: Response) => {
  const text = await response.text();
  expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: {"))
    .map((l) => JSON.parse(l.slice(6)).choices[0]);
};

test("creates a chat, sends one message and streams both channels", async () => {
  const calls = mockFetch(chat(), reply());
  const result = await run();
  const out = await chunks(result.response);
  expect(out.map((c) => c.delta.reasoning_content ?? "").join("")).toBe("hmm!");
  expect(out.map((c) => c.delta.content ?? "").join("")).toBe("Héllo");
  expect(out.at(-1).finish_reason).toBe("stop");

  expect(calls[0].url).toBe("https://chat.qwen.ai/api/v2/chats/new");
  expect(calls[0].body).toMatchObject({ models: ["qwen3.7-max"], chat_type: "t2t" });
  expect(calls[1].url).toBe("https://chat.qwen.ai/api/v2/chat/completions?chat_id=c1");
  expect(result.url).toBe(calls[1].url);
  expect(calls[1].headers).toMatchObject({
    Cookie: "cna=1; token=jwt",
    Authorization: "Bearer jwt",
    Referer: "https://chat.qwen.ai/c/c1",
    "bx-umidtoken": `T2gA${"0".repeat(40)}`,
  });
  const { messages } = calls[1].body;
  expect(messages).toHaveLength(1);
  expect(messages[0].content).toBe("## Instructions\nbe brief\n\n## User\nhi");
  expect(messages[0].feature_config.thinking_enabled).toBe(false);
});

test("non-streaming completion, thinking selection, access token fallback", async () => {
  for (const [model, upstream, thinking] of [
    ["qwen3.8-max-preview", "qwen3.8-max", true],
    ["qwen3-reasoning", "qwen3-reasoning", true],
    ["qwen3-coder-plus", "qwen3-coder-plus", false],
  ] as const) {
    const calls = mockFetch(chat(), reply());
    const { response } = await run({ model, stream: false, credentials: { accessToken: "at" } });
    expect((await response.json()).choices[0].message).toEqual({
      role: "assistant",
      content: "Héllo",
      reasoning_content: "hmm!",
    });
    expect(calls[1].body.model).toBe(upstream);
    expect(calls[1].body.messages[0].feature_config.thinking_enabled).toBe(thinking);
    expect(calls[1].headers.Authorization).toBe("Bearer at");
  }
});

test("turns tool blocks into tool_calls and keeps tool results in the prompt", async () => {
  const tools = [{ type: "function", function: { name: "read_file", parameters: {} } }];
  const block = '<tool>{"name":"read_file","arguments":{"p":"a"}}</tool>';
  const messages = [
    { role: "user", content: "read a" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "t1", function: { name: "read_file", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "t1", content: "contents" },
  ];
  for (const stream of [true, false]) {
    const calls = mockFetch(chat(), sse({ content: block.slice(0, 10) }, { content: block.slice(10) }));
    const { response } = await run({ body: { messages, tools }, stream });
    if (stream) {
      const out = await chunks(response);
      expect(out[0].delta.tool_calls[0]).toMatchObject({ index: 0, function: { name: "read_file" } });
      expect(out[0].delta.content).toBeNull();
      expect(out.at(-1).finish_reason).toBe("tool_calls");
    } else {
      expect((await response.json()).choices[0].finish_reason).toBe("tool_calls");
    }
    expect(calls[1].body.messages[0].content).toContain("Result of read_file: contents");
    expect(calls[1].body.messages[0].content).toContain("Available tools:");
  }
});

test("maps errors", async () => {
  const status = async (...replies: Array<Response | Error>) => {
    mockFetch(...replies);
    return (await run()).response.status;
  };
  const html = () => new Response("<html>", { headers: { "Content-Type": "text/html" } });
  expect(await status(html())).toBe(401);
  expect(await status(new Response("", { status: 504 }))).toBe(401);
  expect(await status(chat(), html())).toBe(401);
  expect(await status(chat(), Response.json({ ret: ["FAIL_SYS_USER_VALIDATE"] }))).toBe(401);
  expect(await status(new Response("limit", { status: 429 }))).toBe(429);
  expect(await status(Response.json({ data: {} }))).toBe(502);
  expect(await status(new Error("down"))).toBe(502);
  expect(await status(chat(), Response.json({ success: false }))).toBe(502);
  expect((await run({ credentials: {} })).response.status).toBe(401);
  expect((await run({ body: { messages: [] } })).response.status).toBe(400);
  expect((await run({ signal: AbortSignal.abort() })).response.status).toBe(499);
});
