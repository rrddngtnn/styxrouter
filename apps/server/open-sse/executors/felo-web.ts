/**
 * FeloWebExecutor — anonymous access to felo.ai.
 *
 * One request is two calls: create a search thread, then read its event stream.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { BaseExecutor, type ExecuteInput, type ProviderCredentials } from "./base.ts";
import { makeExecutorErrorResult, sanitizeErrorMessage } from "../utils/error.ts";

const ORIGIN = "https://felo.ai";
const THREADS_URL = `${ORIGIN}/api-proxy/main/search/threads`;
const HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
  Origin: ORIGIN,
  Referer: `${ORIGIN}/`,
};
const CATEGORIES: Record<string, string> = {
  "felo-chat": "chat",
  "felo-search": "google",
  "felo-scholar": "scholar",
  "felo-social": "social",
  "felo-document": "document",
};

class UpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function lastUserText(body: unknown): string {
  const messages = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages)) return "";
  const content = messages.findLast((m) => m?.role === "user")?.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function threadPayload(model: string, query: string) {
  const searchId = randomUUID();
  return {
    agent_lang: "en",
    auto_routing: true,
    category: CATEGORIES[model.replace(/^felo-web\//, "")] ?? "chat",
    device_id: randomBytes(16).toString("hex"),
    document_action: "",
    documents: [],
    enable_task_state: true,
    lang: "",
    mode: "concise",
    model: "",
    process_id: searchId,
    query,
    query_from: "default",
    search_options: { langcode: "en-US" },
    search_uuid: searchId,
    search_video: true,
    selected_resource_ids: [],
    slide_template_uid: "",
    slides_source: { type: "ask_question", files: {} },
    source_message_rid: "",
    stream_protocol: "message_center_v1",
  };
}

async function ensureOk(response: Response): Promise<Response> {
  if (response.ok) return response;
  const detail = (await response.text().catch(() => "")).slice(0, 300);
  throw new UpstreamError(
    response.status >= 500 ? 502 : response.status,
    `Felo request failed (${response.status}): ${detail}`
  );
}

async function createThread(
  payload: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal | null
): Promise<string> {
  const response = await ensureOk(
    await fetch(THREADS_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    })
  );
  const data = await response.json().catch(() => null);
  const key = data?.stream_key ?? data?.data?.stream_key;
  if (typeof key !== "string" || !key) {
    throw new UpstreamError(502, "Felo did not return a stream key");
  }
  return key;
}

/** Returns the answer text carried by one stream line, if it is an answer event. */
function answerText(line: string): string {
  if (!line.startsWith("data:{")) return "";
  try {
    const event = JSON.parse(JSON.parse(line.slice(5)).content)?.data;
    return event?.type === "answer" && typeof event.data?.text === "string" ? event.data.text : "";
  } catch {
    return "";
  }
}

/** Yields only the newly arrived part of Felo's cumulative answer snapshots. */
async function* answerDeltas(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal | null
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  let seen = "";
  for (let done = false; !done; ) {
    const chunk = await reader.read();
    signal?.throwIfAborted();
    done = chunk.done;
    pending += done ? `${decoder.decode()}\n` : decoder.decode(chunk.value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const text = answerText(line.trimEnd());
      if (!text) continue;
      const delta = text.startsWith(seen) ? text.slice(seen.length) : text;
      seen = text;
      if (delta) yield delta;
    }
  }
}

function completionStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deltas: AsyncGenerator<string>,
  model: string
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const base = {
    id: `chatcmpl-felo-${randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
  };
  const frame = (delta: object, finish: string | null = null) =>
    encoder.encode(
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    );
  let first = true;
  let cancelled = false;

  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await deltas.next();
        if (cancelled) return;
        if (!done) {
          controller.enqueue(frame({ ...(first && { role: "assistant" }), content: value }));
          first = false;
          return;
        }
        controller.enqueue(frame({}, "stop"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        if (!cancelled) controller.error(new Error(sanitizeErrorMessage((error as Error).message)));
      }
    },
    async cancel(reason) {
      cancelled = true;
      await reader.cancel(reason).catch(() => {});
    },
  });
}

export class FeloWebExecutor extends BaseExecutor {
  constructor() {
    super("felo-web", { id: "felo-web", baseUrl: ORIGIN });
  }

  async testConnection(
    _credentials?: ProviderCredentials,
    signal?: AbortSignal | null
  ): Promise<boolean> {
    try {
      await createThread(threadPayload("felo-chat", "ping"), HEADERS, signal);
      return true;
    } catch {
      return false;
    }
  }

  async execute({ model, body, stream, signal, upstreamExtraHeaders }: ExecuteInput) {
    const query = lastUserText(body);
    if (!query) {
      return makeExecutorErrorResult(400, "Felo requires a user message with text", body, THREADS_URL);
    }

    const headers = { ...HEADERS, ...upstreamExtraHeaders };
    const payload = threadPayload(model, query);
    const fail = (status: number, message: string) =>
      makeExecutorErrorResult(status, message, payload, THREADS_URL);

    try {
      signal?.throwIfAborted();
      const key = await createThread(payload, headers, signal);
      const upstream = await ensureOk(
        await fetch(`${ORIGIN}/api/message/v1/stream/${encodeURIComponent(key)}?offset=0`, {
          headers,
          signal,
        })
      );
      if (!upstream.body) return fail(502, "Felo returned an empty stream");

      const reader = upstream.body.getReader();
      const deltas = answerDeltas(reader, signal);
      let response: Response;
      if ((body as { stream?: unknown }).stream !== false && stream !== false) {
        response = new Response(completionStream(reader, deltas, model), {
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
        });
      } else {
        let content = "";
        for await (const delta of deltas) content += delta;
        response = Response.json({
          id: `chatcmpl-felo-${randomUUID()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [
            { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
          ],
        });
      }
      return { response, url: THREADS_URL, headers, transformedBody: payload };
    } catch (error) {
      if (signal?.aborted || (error as Error)?.name === "AbortError") {
        return fail(499, "Request cancelled");
      }
      if (error instanceof UpstreamError) return fail(error.status, error.message);
      return fail(502, `Felo request failed: ${(error as Error)?.message ?? error}`);
    }
  }
}
