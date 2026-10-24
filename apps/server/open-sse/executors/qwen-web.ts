/**
 * QwenWebExecutor — chat.qwen.ai with a signed-in browser session.
 *
 * Every request opens a fresh chat and sends the conversation as one user message.
 */
import { randomUUID } from "node:crypto";
import { BaseExecutor, type ExecuteInput } from "./base.ts";
import { makeExecutorErrorResult, sanitizeErrorMessage } from "../utils/error.ts";
import { buildToolAwareResult, prepareToolMessages } from "../translator/webTools.ts";
import { buildQwenCookieHeader, extractQwenToken } from "@/lib/providers/webCookieAuth";

const ORIGIN = "https://chat.qwen.ai";
const NEW_CHAT_URL = `${ORIGIN}/api/v2/chats/new`;
const COMPLETIONS_URL = `${ORIGIN}/api/v2/chat/completions`;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";
const UMID_FALLBACK = `T2gA${"0".repeat(40)}`;
const SIGN_IN_ADVICE =
  "Qwen rejected the browser session. Sign in at chat.qwen.ai again and paste fresh cookies.";
const WAF_MARKERS = /^\s*<|aliyun_waf|FAIL_SYS_USER_VALIDATE|x5secdata|\/_____tmd_____\//i;
const MODEL_ALIASES: Record<string, string> = {
  "qwen-plus": "qwen3.7-plus",
  "qwen3-plus": "qwen3.7-plus",
  "qwen-max": "qwen3.7-max",
  "qwen3-max": "qwen3.7-max",
  qwen: "qwen3.7-max",
  qwen3: "qwen3.7-max",
  "qwen-turbo": "qwen3.6-plus",
  "qwen3-flash": "qwen3.6-plus",
  "qwen3.8-max-preview": "qwen3.8-max",
  "qwen3-coder-flash": "qwen3.6-plus",
};

type Message = {
  role: string;
  content: unknown;
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
};
type Delta = { content?: string; reasoning_content?: string };

class UpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

/**
 * Flattens system instructions and the latest user turn into one prompt. Tool calls and
 * results after that turn are kept, so the model can continue instead of calling again.
 */
function buildPrompt(messages: Message[]): string {
  const userAt = messages.findLastIndex((m) => m?.role === "user");
  const request = textOf(messages[userAt]?.content).trim();
  if (!request) return "";

  const isSystem = (m: Message) => m?.role === "system" || m?.role === "developer";
  const system = messages
    .filter(isSystem)
    .map((m) => textOf(m.content).trim())
    .filter(Boolean)
    .join("\n\n");

  const callNames = new Map<string, string>();
  const progress: string[] = [];
  for (const m of messages.slice(userAt + 1)) {
    if (m.role === "assistant") {
      const text = textOf(m.content).trim();
      if (text) progress.push(`Assistant: ${text}`);
      for (const call of m.tool_calls ?? []) {
        const name = call.function?.name ?? "tool";
        if (call.id) callNames.set(call.id, name);
        progress.push(`Assistant called ${name} with ${call.function?.arguments ?? "{}"}`);
      }
    } else if (m.role === "tool") {
      const name = callNames.get(m.tool_call_id ?? "") ?? m.name ?? "tool";
      progress.push(`Result of ${name}: ${textOf(m.content)}`);
    }
  }

  if (!system && progress.length === 0) return request;
  const sections = [];
  if (system) sections.push(`## Instructions\n${system}`);
  sections.push(`## User\n${request}`);
  if (progress.length) sections.push(`## Progress so far\n${progress.join("\n")}`);
  return sections.join("\n\n");
}

function completionPayload(requested: string, chatId: string, content: string) {
  const model = MODEL_ALIASES[requested] ?? requested;
  const thinking = model === "qwen3.8-max" || /think|reason|r1/i.test(requested);
  return {
    stream: true,
    incremental_output: true,
    chat_id: chatId,
    chat_mode: "normal",
    model,
    parent_id: null,
    messages: [
      {
        fid: randomUUID(),
        parentId: null,
        parent_id: null,
        childrenIds: [],
        role: "user",
        content,
        user_action: "chat",
        files: [],
        timestamp: Math.floor(Date.now() / 1000),
        models: [model],
        chat_type: "t2t",
        sub_chat_type: "t2t",
        feature_config: {
          thinking_enabled: thinking,
          auto_thinking: thinking,
          output_schema: "phase",
          research_mode: "normal",
          auto_search: false,
        },
      },
    ],
  };
}

/** Throws for anything that is not a usable upstream reply; returns the body otherwise. */
async function checkReply(response: Response): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (response.status === 504 || type.includes("text/html")) {
    throw new UpstreamError(401, SIGN_IN_ADVICE);
  }
  if (response.ok && type.includes("text/event-stream")) return response;

  const text = await response.text();
  if (WAF_MARKERS.test(text)) throw new UpstreamError(401, SIGN_IN_ADVICE);
  if (!response.ok) {
    throw new UpstreamError(
      response.status,
      `Qwen request failed (${response.status}): ${text.slice(0, 300)}`
    );
  }
  return new Response(text, { headers: response.headers });
}

async function* readDeltas(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal | null
): AsyncGenerator<Delta> {
  const decoder = new TextDecoder();
  let pending = "";
  for (let done = false; !done; ) {
    const chunk = await reader.read();
    signal?.throwIfAborted();
    done = chunk.done;
    pending += done ? `${decoder.decode()}\n` : decoder.decode(chunk.value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      let event;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      if (event?.error) {
        throw new Error(
          `Qwen stream error: ${event.error.details ?? event.error.message ?? event.error.code}`
        );
      }
      const delta = event?.choices?.[0]?.delta;
      if (typeof delta?.content !== "string" || !delta.content) continue;
      if (delta.phase === "think" || delta.phase === "thinking_summary") {
        yield { reasoning_content: delta.content };
      } else if (!delta.phase || delta.phase === "answer") {
        yield { content: delta.content };
      }
    }
  }
}

async function collect(deltas: AsyncGenerator<Delta>) {
  let content = "";
  let reasoning = "";
  for await (const delta of deltas) {
    content += delta.content ?? "";
    reasoning += delta.reasoning_content ?? "";
  }
  return { content, reasoning };
}

/** The whole reply as one message, with tool calls extracted when tools were offered. */
async function finalMessage(deltas: AsyncGenerator<Delta>, tools: unknown) {
  const { content, reasoning } = await collect(deltas);
  const parsed = tools
    ? buildToolAwareResult(content, tools, "qwen")
    : { content, toolCalls: null, finishReason: "stop" };
  return {
    finishReason: parsed.finishReason,
    message: {
      role: "assistant",
      content: parsed.toolCalls && !parsed.content ? null : parsed.content,
      ...(reasoning && { reasoning_content: reasoning }),
      ...(parsed.toolCalls && { tool_calls: parsed.toolCalls }),
    },
  };
}

type Choice = { delta: object; finish_reason: string | null };

async function* choices(deltas: AsyncGenerator<Delta>, tools: unknown): AsyncGenerator<Choice> {
  if (tools) {
    const { message, finishReason } = await finalMessage(deltas, tools);
    const { tool_calls, ...delta } = message;
    yield {
      delta: {
        ...delta,
        ...(tool_calls && { tool_calls: tool_calls.map((call, index) => ({ index, ...call })) }),
      },
      finish_reason: null,
    };
    yield { delta: {}, finish_reason: finishReason };
    return;
  }
  let role: { role?: string } = { role: "assistant" };
  for await (const delta of deltas) {
    yield { delta: { ...role, ...delta }, finish_reason: null };
    role = {};
  }
  yield { delta: {}, finish_reason: "stop" };
}

function sseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  source: AsyncGenerator<Choice>,
  model: string
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const base = {
    id: `chatcmpl-qwen-${randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
  };
  let cancelled = false;

  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await source.next();
        if (cancelled) return;
        if (!done) {
          const chunk = { ...base, choices: [{ index: 0, ...value }] };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          return;
        }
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

export class QwenWebExecutor extends BaseExecutor {
  constructor() {
    super("qwen-web", { id: "qwen-web", baseUrl: ORIGIN });
  }

  async execute(input: ExecuteInput) {
    const { body, credentials, signal, stream, upstreamExtraHeaders } = input;
    const request = (body ?? {}) as Record<string, unknown>;
    let url = NEW_CHAT_URL;
    const fail = (status: number, message: string) =>
      makeExecutorErrorResult(status, message, body, url);

    const pasted = String(credentials?.apiKey ?? "");
    const cookie = buildQwenCookieHeader(pasted);
    const token =
      extractQwenToken(pasted) || extractQwenToken(String(credentials?.accessToken ?? ""));
    if (!cookie && !token) return fail(401, SIGN_IN_ADVICE);

    const { effectiveMessages, hasTools, requestedTools } = prepareToolMessages(
      request,
      Array.isArray(request.messages) ? (request.messages as Message[]) : []
    );
    const prompt = buildPrompt(effectiveMessages as Message[]);
    if (!prompt) return fail(400, "Qwen requires a user message with text");

    const requested = String(input.model || request.model || "qwen3.7-max").replace(
      /^qwen-web\//,
      ""
    );
    const umid = credentials?.providerSpecificData?.bxUmidToken;
    const headersFor = (referer: string): Record<string, string> => ({
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      Origin: ORIGIN,
      Referer: referer,
      source: "web",
      version: "0.2.81",
      "x-request-id": randomUUID(),
      "bx-v": "2.5.36",
      "bx-umidtoken": typeof umid === "string" && umid ? umid : UMID_FALLBACK,
      ...(cookie && { Cookie: cookie }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...upstreamExtraHeaders,
    });
    const post = async (target: string, referer: string, payload: unknown) => {
      url = target;
      const headers = headersFor(referer);
      const response = await fetch(target, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal,
      });
      return { headers, response: await checkReply(response) };
    };

    try {
      signal?.throwIfAborted();
      const model = MODEL_ALIASES[requested] ?? requested;
      const created = await post(NEW_CHAT_URL, `${ORIGIN}/`, {
        title: "New Chat",
        models: [model],
        chat_mode: "normal",
        chat_type: "t2t",
        timestamp: Date.now(),
      });
      const chatId = (await created.response.json().catch(() => null))?.data?.id;
      if (typeof chatId !== "string" || !chatId) return fail(502, "Qwen did not return a chat id");

      const payload = completionPayload(requested, chatId, prompt);
      const id = encodeURIComponent(chatId);
      const { headers, response: upstream } = await post(
        `${COMPLETIONS_URL}?chat_id=${id}`,
        `${ORIGIN}/c/${id}`,
        payload
      );
      // Failures can arrive as a 200 JSON envelope instead of an event stream.
      if (upstream.headers.get("content-type")?.includes("application/json")) {
        return fail(502, `Qwen request failed: ${(await upstream.text()).slice(0, 300)}`);
      }
      if (!upstream.body) return fail(502, "Qwen returned an empty stream");

      const reader = upstream.body.getReader();
      const deltas = readDeltas(reader, signal);
      const tools = hasTools ? requestedTools : null;
      let response: Response;
      if (stream) {
        response = new Response(sseStream(reader, choices(deltas, tools), requested), {
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
        });
      } else {
        const { message, finishReason } = await finalMessage(deltas, tools);
        response = Response.json({
          id: `chatcmpl-qwen-${randomUUID()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: requested,
          choices: [{ index: 0, message, finish_reason: finishReason }],
        });
      }
      return { response, url, headers, transformedBody: payload };
    } catch (error) {
      if (signal?.aborted) return fail(499, "Request cancelled");
      if (error instanceof UpstreamError) return fail(error.status, error.message);
      return fail(502, `Qwen request failed: ${(error as Error)?.message ?? error}`);
    }
  }
}
