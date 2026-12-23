import { afterEach, expect, test } from "bun:test";
import { FeloWebExecutor } from "../open-sse/executors/felo-web.ts";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Call = { url: string; init?: RequestInit };
function mockFetch(...replies: Array<Response | Error>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const reply = replies.shift()!;
    if (reply instanceof Error) throw reply;
    return reply;
  }) as typeof fetch;
  return calls;
}

const line = (type: string, text: string) =>
  `data:${JSON.stringify({ content: JSON.stringify({ data: { type, data: { text } } }) })}\n`;

function chunked(text: string, size = 7) {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
        controller.close();
      },
    })
  );
}
const thread = () => Response.json({ stream_key: "key1" });
const answer = () =>
  chunked(
    line("answer", "Hé") +
      line("final_contexts", "source") +
      line("answer", "Héllo") +
      line("answer", " again").trimEnd()
  );

const run = (extra: object = {}) =>
  new FeloWebExecutor().execute({
    model: "felo-web/felo-search",
    body: {
      messages: [
        { role: "user", content: "old" },
        { role: "assistant", content: "x" },
        { role: "user", content: [{ type: "text", text: "hi" }] },
      ],
    },
    stream: true,
    credentials: {},
    ...extra,
  });

test("sends the thread request and streams only new text", async () => {
  const calls = mockFetch(thread(), answer());
  const { response } = await run();
  const sse = await response.text();
  const text = sse
    .split("\n")
    .filter((l) => l.startsWith("data: {"))
    .map((l) => JSON.parse(l.slice(6)).choices[0].delta.content ?? "");
  expect(text).toEqual(["Hé", "llo", " again", ""]);
  expect(sse.endsWith("data: [DONE]\n\n")).toBe(true);

  expect(calls[0].url).toBe("https://felo.ai/api-proxy/main/search/threads");
  expect(calls[1].url).toBe("https://felo.ai/api/message/v1/stream/key1?offset=0");
  expect(calls[0].init?.headers).toMatchObject({ Origin: "https://felo.ai" });
  const sent = JSON.parse(String(calls[0].init?.body));
  expect(sent).toMatchObject({
    category: "google",
    query: "hi",
    stream_protocol: "message_center_v1",
    slides_source: { type: "ask_question", files: {} },
  });
  expect(sent.device_id).toMatch(/^[0-9a-f]{32}$/);
  expect(sent.process_id).toBe(sent.search_uuid);
});

test("returns one completion when not streaming; unknown model is chat", async () => {
  const calls = mockFetch(thread(), answer());
  const { response } = await run({ stream: false, model: "nope" });
  expect((await response.json()).choices[0].message.content).toBe("Héllo again");
  expect(JSON.parse(String(calls[0].init?.body)).category).toBe("chat");
});

test("maps errors", async () => {
  mockFetch();
  expect((await run({ body: { messages: [] } })).response.status).toBe(400);
  mockFetch(new Response("boom", { status: 503 }));
  expect((await run()).response.status).toBe(502);
  mockFetch(Response.json({}));
  expect((await run()).response.status).toBe(502);
  mockFetch(thread(), new Response("slow down", { status: 429 }));
  expect((await run()).response.status).toBe(429);
  mockFetch(new Error("failed at /srv/app/x.ts\n    at stack"));
  const failed = await run();
  expect(failed.response.status).toBe(502);
  expect((await failed.response.json()).error.message).not.toContain("/srv/app");
  mockFetch();
  expect((await run({ signal: AbortSignal.abort() })).response.status).toBe(499);
});

test("testConnection needs a stream key", async () => {
  mockFetch(thread());
  expect(await new FeloWebExecutor().testConnection()).toBe(true);
  mockFetch(Response.json({}));
  expect(await new FeloWebExecutor().testConnection()).toBe(false);
});
