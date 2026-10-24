import { BaseExecutor, type ExecuteInput } from "./base.ts";
import { solveDeepSeekPowAsync } from "../lib/deepseek-pow.ts";
import { type OpenAIToolCall } from "../translator/webTools.ts";
import {
  serializeDeepSeekToolPrompt,
  parseDeepSeekToolCalls,
  buildToolConversationPrompt,
} from "../translator/deepseekWebTools.ts";
import { sanitizeErrorMessage } from "../utils/error.ts";
import {
  isThinkingModel,
  isSearchModel,
  formatStreamContent,
  appendSearchCitations,
  type DeepSeekSearchResult,
} from "./deepseek-web/stream-format.ts";
import { createFinishedDrainScheduler } from "./deepseek-web-done-terminator.ts";
import { randomBytes, randomUUID } from "node:crypto";

export const DEEPSEEK_WEB_BASE = "https://chat.deepseek.com";
const DEEPSEEK_API_BASE = `${DEEPSEEK_WEB_BASE}/api`;
const COMPLETION_URL = `${DEEPSEEK_API_BASE}/v0/chat/completion`;

// Headers identifying the web client; sent with every API request.
const FAKE_HEADERS: Record<string, string> = {
  Accept: "*/*",
  "Accept-Encoding": "gzip, deflate, br, zstd",
  "Accept-Language": "en-US,en;q=0.9",
  Origin: DEEPSEEK_WEB_BASE,
  Referer: `${DEEPSEEK_WEB_BASE}/`,
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
  "X-Client-Bundle-Id": "com.deepseek.chat",
  "X-Client-Locale": "en-US",
  "X-Client-Platform": "web",
  "X-Client-Version": "2.0.0",
};

// ── Types ────────────────────────────────────────────────────────────────

interface PowChallenge {
  algorithm: string;
  challenge: string;
  salt: string;
  signature: string;
  difficulty: number;
  expire_at: number;
  expire_after: number;
  target_path: string;
}

interface TokenInfo {
  accessToken: string;
  expiresAt: number;
}

// ── Token cache (keyed by userToken → short-lived access token) ─────────

const tokenCache = new Map<string, TokenInfo>();
const sessionCache = new Map<
  string,
  { sessionId: string; createdAt: number }
>();

const CACHE_MAX_SIZE = 100;

function evictOldest(cache: Map<string, unknown>): void {
  if (cache.size >= CACHE_MAX_SIZE) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

export function extractUserToken(
  credentials: Record<string, unknown>,
): string | null {
  const raw = credentials?.apiKey || credentials?.accessToken;
  if (typeof raw !== "string" || raw.length === 0) return null;
  // Handle JSON-wrapped tokens (DeepSeek stores token as {"value":"..."})
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.value === "string") return parsed.value;
  } catch {
    // not JSON, use raw
  }
  return raw;
}

function errorResponse(
  status: number,
  message: string,
  dsCode?: number,
): Response {
  return new Response(
    JSON.stringify({
      error: {
        message,
        type: "upstream_error",
        code: dsCode ?? `HTTP_${status}`,
      },
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

function resolveModelOptions(
  model?: string,
  bodyObj: Record<string, unknown> = {},
): {
  modelType: string;
  thinkingEnabled: boolean;
  searchEnabled: boolean;
} {
  const name = String(model || "").toLowerCase();
  return {
    modelType: /pro|expert/.test(name) ? "expert" : "default",
    thinkingEnabled:
      isThinkingModel(name) ||
      bodyObj.thinking_enabled === true ||
      bodyObj.thinking === true ||
      Boolean(bodyObj.reasoning_effort),
    // Narrower than isSearchModel(): only an explicit "search" turns upstream search on.
    searchEnabled:
      name.includes("search") ||
      [bodyObj.search_enabled, bodyObj.search, bodyObj.web_search].includes(
        true,
      ),
  };
}

function generateFakeCookie(): string {
  const now = Date.now();
  return [
    `intercom-HWWAFSESTIME=${now}`,
    `HWWAFSESID=${randomBytes(9).toString("hex")}`,
    `Hm_lvt_${randomUUID()}=${Math.floor(now / 1000)}`,
    `_frid=${randomUUID()}`,
  ].join("; ");
}

function buildHeaders(bearer: string): Record<string, string> {
  return {
    ...FAKE_HEADERS,
    Authorization: `Bearer ${bearer}`,
    "X-Client-Timezone-Offset": String(new Date().getTimezoneOffset() * -60),
    Cookie: generateFakeCookie(),
  };
}

async function solvePow(challenge: PowChallenge): Promise<string> {
  const { algorithm, salt, signature, target_path } = challenge;
  const answer = await solveDeepSeekPowAsync(
    algorithm,
    challenge.challenge,
    salt,
    challenge.difficulty,
    challenge.expire_at,
  );
  if (answer < 0)
    throw new Error(
      "DeepSeek PoW challenge has no answer within its difficulty",
    );
  const proof = {
    algorithm,
    challenge: challenge.challenge,
    salt,
    answer,
    signature,
    target_path,
  };
  return Buffer.from(JSON.stringify(proof)).toString("base64");
}

// ── Upstream stream parsing ─────────────────────────────────────────────

type Channel = "content" | "reasoning_content";

interface Piece {
  channel: Channel;
  text: string;
}

function fragmentChannel(type: unknown): Channel | null {
  const kind = typeof type === "string" ? type.toUpperCase() : "";
  if (kind === "THINK") return "reasoning_content";
  return kind === "ANSWER" || kind === "RESPONSE" ? "content" : null;
}

/** Turns decoded upstream events into text pieces, tracking the phase and search results. */
function createEventReader(thinkingEnabled: boolean) {
  let current: Channel = thinkingEnabled ? "reasoning_content" : "content";
  let results: DeepSeekSearchResult[] = [];

  const setThinking = (flag: unknown) => {
    if (typeof flag === "boolean")
      current = flag ? "reasoning_content" : "content";
  };

  const read = (event: any): Piece[] => {
    const pieces: Piece[] = [];
    const push = (text: unknown) => {
      if (typeof text === "string" && text)
        pieces.push({ channel: current, text });
    };
    const addFragments = (fragments: unknown) => {
      for (const fragment of Array.isArray(fragments)
        ? fragments
        : [fragments]) {
        current = fragmentChannel(fragment?.type) ?? current;
        push(fragment?.content);
      }
    };
    const { p: path, o: operation, v: value } = event ?? {};

    if (path === "response/search_status") return pieces;
    if (path === "response/search_results") {
      if (!Array.isArray(value)) return pieces;
      if (operation !== "BATCH") {
        results = value.map((entry) => ({ ...entry }));
        return pieces;
      }
      for (const patch of value) {
        const index = /^(\d+)\/cite_index$/.exec(patch?.p)?.[1];
        const target = index === undefined ? undefined : results[Number(index)];
        if (target) target.cite_index = patch.v;
      }
      return pieces;
    }

    if (value?.response) {
      setThinking(value.response.thinking_enabled);
      if (value.response.fragments) addFragments(value.response.fragments);
    } else if (path === "response/fragments") {
      if (value) addFragments(value);
    } else if (path === "response" && Array.isArray(value)) {
      for (const item of value) {
        if (Array.isArray(item?.v)) {
          push(item.v.map((entry: any) => entry?.content ?? "").join(""));
        } else {
          setThinking(item?.v?.thinking_enabled);
        }
      }
    } else if (!path || String(path).endsWith("/content")) {
      push(value);
    }
    return pieces;
  };

  return { read, searchResults: () => results };
}

/**
 * Reads the upstream SSE body until `[DONE]`, end of body, or the drain window that follows
 * the FINISHED status (the body may stay open after it).
 */
async function consumeDeepSeekStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  thinkingEnabled: boolean,
  onPiece: (piece: Piece) => void,
): Promise<DeepSeekSearchResult[]> {
  const events = createEventReader(thinkingEnabled);
  const decoder = new TextDecoder();
  const drain = createFinishedDrainScheduler(() => {
    reader.cancel().catch(() => {});
  });
  let finished = false;
  let buffer = "";

  /** Returns false once the upstream announced the end of the stream. */
  const handleLine = (line: string): boolean => {
    if (!line.startsWith("data:")) return true;
    const data = line.slice(5).trim();
    if (data === "[DONE]") return false;
    let event: any;
    try {
      event = JSON.parse(data);
    } catch {
      return true;
    }
    events.read(event).forEach(onPiece);
    if (!finished && event?.p === "response/status" && event.v === "FINISHED") {
      finished = true;
      drain.scheduleFinishAfterDrain();
    }
    return true;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode() + "\n"
        : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      if (!lines.every(handleLine)) {
        reader.cancel().catch(() => {});
        break;
      }
      if (done) break;
    }
  } catch (err) {
    // After FINISHED the reply is complete, so a late transport error loses nothing.
    if (!finished) throw err;
  } finally {
    drain.clearFinishedDrain();
  }
  return events.searchResults();
}

/** Length of a trailing, still incomplete "[citation:n]" marker. */
function openMarkerLength(text: string): number {
  const start = text.lastIndexOf("[");
  if (start < 0) return 0;
  const tail = text.slice(start);
  const open = "[citation:".startsWith(tail) || /^\[citation:\d+$/.test(tail);
  return open ? tail.length : 0;
}

function transformSSE(
  deepseekStream: ReadableStream,
  model: string,
  thinkingEnabled: boolean,
): ReadableStream {
  const reader = deepseekStream.getReader();
  const encoder = new TextEncoder();
  const id = `chatcmpl-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  let cancelled = false;

  return new ReadableStream({
    start(controller) {
      const send = (data: string) => {
        if (!cancelled) controller.enqueue(encoder.encode(`data: ${data}\n\n`));
      };
      const emit = (delta: object, finishReason: string | null = null) =>
        send(
          JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created,
            model,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          }),
        );

      const started = new Set<Channel>();
      let held: Piece | null = null;
      const emitText = ({ channel, text }: Piece) => {
        const formatted = formatStreamContent(
          text,
          model,
          !started.has(channel),
        );
        if (!formatted) return;
        started.add(channel);
        emit({ [channel]: formatted });
      };
      const flush = () => {
        if (held) emitText(held);
        held = null;
      };
      const onPiece = ({ channel, text }: Piece) => {
        if (held && held.channel !== channel) flush();
        const joined = (held?.text ?? "") + text;
        held = null;
        const keep = isSearchModel(model) ? openMarkerLength(joined) : 0;
        if (keep) held = { channel, text: joined.slice(-keep) };
        if (joined.length > keep)
          emitText({ channel, text: joined.slice(0, joined.length - keep) });
      };

      emit({ role: "assistant", content: "" });
      consumeDeepSeekStream(reader, thinkingEnabled, onPiece).then(
        (results) => {
          if (cancelled) return;
          flush();
          const citations = appendSearchCitations(results, model);
          if (citations) emit({ content: `\n\n${citations}` });
          emit({}, "stop");
          send("[DONE]");
          controller.close();
        },
        (err) => {
          if (!cancelled) controller.error(err);
        },
      );
    },
    cancel(reason) {
      cancelled = true;
      return reader.cancel(reason);
    },
  });
}

async function collectSSEContent(
  deepseekStream: ReadableStream,
  model: string,
  thinkingEnabled: boolean,
): Promise<{ content: string; reasoningContent: string }> {
  const raw: Record<Channel, string> = { content: "", reasoning_content: "" };
  const results = await consumeDeepSeekStream(
    deepseekStream.getReader(),
    thinkingEnabled,
    ({ channel, text }) => {
      raw[channel] += text;
    },
  );
  const citations = appendSearchCitations(results, model);
  return {
    content:
      formatStreamContent(raw.content, model) +
      (citations ? `\n\n${citations}` : ""),
    reasoningContent: formatStreamContent(raw.reasoning_content, model),
  };
}

// ── Prompt builder ──────────────────────────────────────────────────────

function extractMessageText(content: unknown): string {
  if (Array.isArray(content)) {
    return (content as any[])
      .filter((item: any) => item.type === "text")
      .map((item: any) => item.text)
      .join("\n");
  }
  return String(content || "");
}

// #10527 — with no explicit `historyWindow`, genuinely multi-turn conversations (any
// assistant turn present, or more than one user turn) now auto-replay a bounded
// trajectory instead of only the last user message, so agentic clients that never send
// OpenAI-native `tools[]` (e.g. Cline, which embeds its own XML tool convention) don't
// silently lose the original task after a couple of tool-result turns. This cap keeps
// the auto-replay bounded for very long agent sessions; set `historyWindow` explicitly
// on the connection to raise or lower it.
const DEFAULT_AUTO_HISTORY_WINDOW = 20;

/**
 * Build the single prompt string the DeepSeek web API accepts.
 *
 * The web endpoint (`/api/v0/chat/completion`) takes only a `prompt` string, not a
 * `messages` array. For a genuinely single-turn request (one user message, no prior
 * assistant turns) we keep the minimal behavior — system prompt(s) + the last user
 * message only — which is fine for plain chat and avoids inflating token usage.
 *
 * For a multi-turn conversation, `historyWindow > 0` stitches the last N non-system
 * messages into a role-tagged transcript so agentic multi-turn clients keep context
 * across turns (rolling-window memory, #2942). With `historyWindow` unset/`<= 0` we now
 * auto-apply a bounded window (`DEFAULT_AUTO_HISTORY_WINDOW`) instead of dropping every
 * earlier turn (#10527) — the previous default silently discarded the original task
 * after a couple of turns for clients (Cline) that never send `tools[]`. The system
 * prompt(s) still lead the prompt and the newest user turn is the last line of the
 * transcript.
 */
export function messagesToPrompt(
  messages: Array<{
    role: string;
    content: string;
    tool_call_id?: string;
    name?: string;
  }>,
  historyWindow = 0,
): string {
  if (messages.length === 0) return "";
  const systemParts: string[] = [];
  const conversation: Array<{ role: string; text: string }> = [];
  const callNameById = new Map<string, string>();
  let lastUserContent = "";
  for (const m of messages) {
    const text = extractMessageText(m.content).trim();
    if (m.role === "system") {
      if (text) systemParts.push(text);
    } else if (m.role === "user" || m.role === "assistant") {
      if (text) conversation.push({ role: m.role, text });
      if (m.role === "user") lastUserContent = text;
      const toolCalls = (m as { tool_calls?: unknown }).tool_calls;
      const calls = Array.isArray(toolCalls)
        ? (toolCalls as Array<{ id?: string; function?: { name?: string } }>)
        : [];
      for (const c of calls) {
        if (c?.id && typeof c.function?.name === "string")
          callNameById.set(c.id, c.function.name);
      }
    } else if (m.role === "tool") {
      // Tool results have no native slot in deepseek-web's single-prompt format. Without
      // this branch they were silently dropped (#4712) — the model never saw the tool
      // output and either re-called the tool endlessly or answered "I don't have that
      // information". Fold them into the transcript as plain text, mirroring the agentic
      // buildToolConversationPrompt() path.
      if (text) {
        const name =
          (m.tool_call_id && callNameById.get(m.tool_call_id)) ||
          m.name ||
          "tool";
        conversation.push({ role: "tool", text: `(${name}) ${text}` });
      }
    }
  }

  const parts: string[] = [];
  if (systemParts.length > 0) {
    parts.push(systemParts.join("\n\n"));
  }

  const effectiveWindow =
    historyWindow > 0
      ? historyWindow
      : conversation.length > 1
        ? DEFAULT_AUTO_HISTORY_WINDOW
        : 0;

  if (effectiveWindow > 0 && conversation.length > 1) {
    // Rolling-window transcript of the most recent turns (#2942, auto-applied per
    // #10527 when no explicit historyWindow is configured and the conversation is
    // genuinely multi-turn).
    const recent = conversation.slice(-effectiveWindow);
    const transcript = recent
      .map((turn) =>
        turn.role === "assistant"
          ? `Assistant: ${turn.text}`
          : turn.role === "tool"
            ? `Tool result ${turn.text}`
            : `User: ${turn.text}`,
      )
      .join("\n\n");
    parts.push(transcript);
  } else if (lastUserContent) {
    parts.push(lastUserContent);
  }

  return parts.join("\n\n").replace(/!\[.*?\]\(.*?\)/g, "");
}

const TOKEN_TTL_SECONDS = 3600;

/** The biz_data payload, which arrives under `data` or at the top level. */
const bizData = (json: any) => json?.data?.biz_data ?? json?.biz_data;

async function acquireAccessToken(
  userToken: string,
  signal?: AbortSignal | null,
  log?: ExecuteInput["log"],
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const cached = tokenCache.get(userToken);
  if (cached && cached.expiresAt > now) return cached.accessToken;
  tokenCache.delete(userToken);

  const resp = await fetch(`${DEEPSEEK_API_BASE}/v0/users/current`, {
    method: "GET",
    headers: buildHeaders(userToken),
    signal: signal ?? undefined,
  });
  if (resp.status === 401 || resp.status === 403) {
    throw new Error("DeepSeek userToken is invalid or expired");
  }
  if (!resp.ok)
    throw new Error(`DeepSeek token request failed: HTTP ${resp.status}`);

  const json: any = await resp.json();
  const accessToken = bizData(json)?.token;
  const rejected = Boolean(json?.code);
  if (rejected || !accessToken) {
    const reason =
      json?.msg || json?.data?.biz_msg || json?.code || "Unknown error";
    throw new Error(`DeepSeek token request failed: ${reason}`);
  }

  evictOldest(tokenCache);
  tokenCache.set(userToken, {
    accessToken,
    expiresAt: now + TOKEN_TTL_SECONDS,
  });
  log?.debug?.("DEEPSEEK-WEB", "Access token refreshed");
  return accessToken;
}

function parseDeepSeekErrorPayload(
  payload: unknown,
): { code?: number; message: string } | null {
  const json = payload as any;
  const code = json?.code;
  if (typeof code !== "number" || code === 0) return null;
  return {
    code,
    message: String(json.msg || json.data?.biz_msg || `DeepSeek error ${code}`),
  };
}

async function postApi(
  path: string,
  accessToken: string,
  body: object,
  signal?: AbortSignal | null,
): Promise<any> {
  const resp = await fetch(`${DEEPSEEK_API_BASE}${path}`, {
    method: "POST",
    headers: {
      ...buildHeaders(accessToken),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: signal ?? undefined,
  });
  if (!resp.ok) throw new Error(`${path} failed: HTTP ${resp.status}`);
  const json: any = await resp.json();
  const error = parseDeepSeekErrorPayload(json);
  if (error)
    throw new Error(`${path} failed with code ${error.code}: ${error.message}`);
  return json;
}

async function createSession(
  accessToken: string,
  signal?: AbortSignal | null,
): Promise<string> {
  const json = await postApi(
    "/v0/chat_session/create",
    accessToken,
    {},
    signal,
  );
  const id = bizData(json)?.chat_session?.id;
  if (!id) throw new Error("DeepSeek did not return a chat session id");
  return id;
}

/** Best effort: a leftover chat session must never fail the request. */
async function deleteSessionOnDeepSeek(
  accessToken: string,
  sessionId: string,
): Promise<void> {
  try {
    await postApi(
      "/v0/chat_session/delete",
      accessToken,
      { chat_session_id: sessionId },
      AbortSignal.timeout(10_000),
    );
  } catch {
    // ignored
  }
}

/** Runs `cleanup` once, when the stream ends, fails or is cancelled. */
function wrapStreamWithCleanup(
  responseStream: ReadableStream,
  cleanup: () => Promise<void>,
): ReadableStream {
  const reader = responseStream.getReader();
  let cleaned = false;
  const runCleanup = () => {
    if (cleaned) return;
    cleaned = true;
    cleanup().catch(() => {});
  };

  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        controller.close();
      } catch (err) {
        controller.error(err);
      }
      runCleanup();
    },
    cancel(reason) {
      runCleanup();
      return reader.cancel(reason);
    },
  });
}

async function getPowChallenge(
  accessToken: string,
  signal?: AbortSignal | null,
): Promise<PowChallenge> {
  const json = await postApi(
    "/v0/chat/create_pow_challenge",
    accessToken,
    { target_path: "/api/v0/chat/completion" },
    signal,
  );
  const challenge = bizData(json)?.challenge;
  if (!challenge) throw new Error("DeepSeek did not return a PoW challenge");
  return challenge;
}

// ── Tool-call response builder (#2820) ──────────────────────────────────

/**
 * Build the executor result for a tool-translated reply. Emits OpenAI `tool_calls`
 * with `finish_reason: "tool_calls"` when tool calls were parsed, otherwise plain
 * content. Supports both streaming (synthetic SSE) and non-streaming clients.
 */
function buildToolAwareResult(opts: {
  stream: boolean;
  clientModel: string;
  content: string;
  reasoningContent?: string;
  toolCalls: OpenAIToolCall[] | null;
  reqHeaders: Record<string, string>;
  requestPayload: unknown;
}) {
  const {
    stream,
    clientModel,
    content,
    reasoningContent,
    toolCalls,
    reqHeaders,
    requestPayload,
  } = opts;
  const hasCalls = !!toolCalls && toolCalls.length > 0;
  const finishReason = hasCalls ? "tool_calls" : "stop";
  const id = `chatcmpl-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);

  if (stream) {
    const encoder = new TextEncoder();
    const emit = (
      controller: ReadableStreamDefaultController,
      delta: object,
      finish: string | null,
    ) => {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created,
            model: clientModel,
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`,
        ),
      );
    };
    const sse = new ReadableStream({
      start(controller) {
        emit(controller, { role: "assistant", content: "" }, null);
        // Surrounding natural-language text (and reasoning) is emitted before the tool_calls
        // so a model reply that interleaves a plan with a call still reaches the client (#7).
        if (reasoningContent)
          emit(controller, { reasoning_content: reasoningContent }, null);
        if (content) emit(controller, { content }, null);
        if (hasCalls) {
          emit(
            controller,
            {
              tool_calls: toolCalls!.map((tc, i) => ({
                index: i,
                id: tc.id,
                type: "function",
                function: {
                  name: tc.function.name,
                  arguments: tc.function.arguments,
                },
              })),
            },
            null,
          );
        }
        emit(controller, {}, finishReason);
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return {
      response: new Response(sse, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        },
      }),
      url: COMPLETION_URL,
      headers: reqHeaders,
      transformedBody: requestPayload,
    };
  }

  const message: Record<string, unknown> = {
    role: "assistant",
    content: content || "",
  };
  if (reasoningContent) message.reasoning_content = reasoningContent;
  if (hasCalls) {
    message.tool_calls = toolCalls;
    if (!content) message.content = null;
  }
  const openaiResponse = {
    id,
    object: "chat.completion",
    created,
    model: clientModel,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
  return {
    response: new Response(JSON.stringify(openaiResponse), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
    url: COMPLETION_URL,
    headers: reqHeaders,
    transformedBody: requestPayload,
  };
}

// ── Executor ─────────────────────────────────────────────────────────────

export class DeepSeekWebExecutor extends BaseExecutor {
  constructor() {
    super("deepseek-web", { baseUrl: DEEPSEEK_WEB_BASE });
  }

  async testConnection(
    credentials: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      const userToken = extractUserToken(credentials);
      if (!userToken) return false;
      const accessToken = await acquireAccessToken(userToken, signal);
      return !!accessToken;
    } catch {
      return false;
    }
  }

  async execute({
    model,
    body,
    stream,
    credentials,
    signal,
    log,
  }: ExecuteInput) {
    const bodyObj = (body || {}) as Record<string, unknown>;

    // chat.deepseek.com's web API only accepts {prompt, ref_file_ids,
    // thinking_enabled, search_enabled} - no native tools field. Instead of failing
    // tool-using requests, translate them (#2820): serialize the OpenAI tools[] into a
    // <tool>...</tool> prompt contract on the way in, and parse the model's text reply
    // back into OpenAI tool_calls on the way out.
    const requestedTools = bodyObj.tools;
    const hasTools = Array.isArray(requestedTools) && requestedTools.length > 0;
    const toolSystemPrompt = hasTools
      ? serializeDeepSeekToolPrompt(requestedTools)
      : "";

    const messages = (
      Array.isArray(bodyObj.messages) ? bodyObj.messages : []
    ) as Array<{
      role: string;
      content: string;
    }>;
    const promptMessages = toolSystemPrompt
      ? [{ role: "system", content: toolSystemPrompt }, ...messages]
      : messages;
    const rawCreds = credentials as unknown as Record<string, unknown>;

    const userToken = extractUserToken(rawCreds);
    if (!userToken) {
      return {
        response: errorResponse(
          400,
          "Invalid credentials: paste your userToken from DeepSeek localStorage " +
            "(DevTools → Application → Local Storage → chat.deepseek.com → userToken)",
        ),
        url: COMPLETION_URL,
        headers: {},
        transformedBody: body,
      };
    }

    const { modelType, thinkingEnabled, searchEnabled } = resolveModelOptions(
      model as string,
      bodyObj,
    );

    // Per-connection memory config (#2942). Defaults preserve the legacy
    // fresh-session-per-request, last-user-message-only behavior.
    const psd = (rawCreds.providerSpecificData ?? {}) as Record<
      string,
      unknown
    >;
    const persistSession = psd.persistSession === true;
    const historyWindow =
      typeof psd.historyWindow === "number" && psd.historyWindow > 0
        ? psd.historyWindow
        : 0;

    try {
      let t0 = Date.now();
      const accessToken = await acquireAccessToken(userToken, signal, log);
      log?.info?.("DEEPSEEK-WEB", `Token acquired in ${Date.now() - t0}ms`);

      // Tool (agentic) requests replay the whole trajectory — prior tool calls and their
      // results — so the model keeps context across turns instead of restarting each time.
      // Plain chat keeps the legacy last-user-message / rolling-window behavior.
      const prompt = hasTools
        ? buildToolConversationPrompt(messages, toolSystemPrompt)
        : messagesToPrompt(promptMessages, historyWindow);
      const refFileIds = Array.isArray(bodyObj.ref_file_ids)
        ? bodyObj.ref_file_ids
        : [];
      log?.info?.(
        "DEEPSEEK-WEB",
        `model_type=${modelType}, thinking=${thinkingEnabled}, search=${searchEnabled}, files=${refFileIds.length}, stream=${stream !== false}, persist=${persistSession}, window=${historyWindow}`,
      );

      // One completion attempt against a given session id (fresh PoW per attempt).
      const performCompletion = async (sid: string) => {
        const powChallenge = await getPowChallenge(accessToken, signal);
        const powAnswer = await solvePow(powChallenge);
        const reqHeaders: Record<string, string> = {
          ...buildHeaders(accessToken),
          "Content-Type": "application/json",
          "X-Ds-Pow-Response": powAnswer,
        };
        const requestPayload = {
          chat_session_id: sid,
          parent_message_id: null,
          model_type: modelType,
          prompt,
          ref_file_ids: refFileIds,
          thinking_enabled: thinkingEnabled,
          search_enabled: searchEnabled,
          preempt: false,
        };
        const resp = await fetch(COMPLETION_URL, {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify(requestPayload),
          signal: signal ?? undefined,
        });
        return { resp, reqHeaders, requestPayload };
      };

      // Acquire a session. With persistSession we reuse one upstream session per
      // userToken (rolling-window memory); otherwise we create a fresh one per
      // request (legacy behavior — dodges stale sessions when the user deletes
      // chats in the DeepSeek UI). (#2942)
      const acquireSession = async (): Promise<{
        sessionId: string;
        reused: boolean;
      }> => {
        if (persistSession) {
          const cached = sessionCache.get(userToken);
          if (cached) return { sessionId: cached.sessionId, reused: true };
          const created = await createSession(accessToken, signal);
          evictOldest(sessionCache);
          sessionCache.set(userToken, {
            sessionId: created,
            createdAt: Date.now(),
          });
          return { sessionId: created, reused: false };
        }
        return {
          sessionId: await createSession(accessToken, signal),
          reused: false,
        };
      };

      t0 = Date.now();
      let { sessionId, reused: reusedSession } = await acquireSession();
      log?.info?.(
        "DEEPSEEK-WEB",
        `Session ${reusedSession ? "reused" : "created"} in ${Date.now() - t0}ms`,
      );

      t0 = Date.now();
      log?.info?.("DEEPSEEK-WEB", `POST ${COMPLETION_URL}`);
      let { resp, reqHeaders, requestPayload } =
        await performCompletion(sessionId);
      log?.info?.(
        "DEEPSEEK-WEB",
        `Completion response in ${Date.now() - t0}ms, status=${resp.status}`,
      );

      // A reused session that fails is likely stale (user deleted the chat in the
      // DeepSeek UI). Drop it, create a fresh session, and retry once. (#2942)
      if (!resp.ok && persistSession && reusedSession) {
        log?.warn?.(
          "DEEPSEEK-WEB",
          "Reused session failed — retrying with a fresh session",
        );
        sessionCache.delete(userToken);
        sessionId = await createSession(accessToken, signal);
        evictOldest(sessionCache);
        sessionCache.set(userToken, { sessionId, createdAt: Date.now() });
        reusedSession = false;
        ({ resp, reqHeaders, requestPayload } =
          await performCompletion(sessionId));
      }

      if (!resp.ok) {
        const status = resp.status;
        let errMsg = `DeepSeek API error (${status})`;
        if (status === 401 || status === 403) {
          tokenCache.delete(userToken);
          errMsg =
            "DeepSeek token expired — get a fresh userToken from localStorage.";
        } else if (status === 429) {
          errMsg = "DeepSeek rate limited. Wait and retry.";
        }
        log?.warn?.("DEEPSEEK-WEB", errMsg);

        try {
          const errBody = await resp.json();
          if (errBody?.code && errBody.code !== 0) {
            errMsg = `DeepSeek error ${errBody.code}: ${errBody.msg}`;
          }
        } catch {
          /* ignore */
        }

        if (persistSession) sessionCache.delete(userToken);
        deleteSessionOnDeepSeek(accessToken, sessionId).catch(() => {});
        return {
          response: errorResponse(status, errMsg),
          url: COMPLETION_URL,
          headers: reqHeaders,
          transformedBody: requestPayload,
        };
      }

      // Check for HTTP 200 with DeepSeek error JSON
      const ct = resp.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        try {
          const json = await resp.json();
          const parsed = parseDeepSeekErrorPayload(json);
          if (parsed) {
            const errMsg = `DeepSeek error ${parsed.code}: ${parsed.message}`;
            log?.warn?.("DEEPSEEK-WEB", errMsg);
            const status =
              parsed.code === 40003 ? 401 : parsed.code === 40002 ? 429 : 502;
            if (parsed.code === 40003) {
              tokenCache.delete(userToken);
            }
            if (persistSession) sessionCache.delete(userToken);
            deleteSessionOnDeepSeek(accessToken, sessionId).catch(() => {});
            return {
              response: errorResponse(status, errMsg, parsed.code),
              url: COMPLETION_URL,
              headers: reqHeaders,
              transformedBody: requestPayload,
            };
          }
          if (!persistSession)
            deleteSessionOnDeepSeek(accessToken, sessionId).catch(() => {});
          return {
            response: new Response(JSON.stringify(json), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
            url: COMPLETION_URL,
            headers: reqHeaders,
            transformedBody: requestPayload,
          };
        } catch {
          /* not JSON, continue */
        }
      }

      // Persistent sessions are kept across requests for reuse; only delete the
      // upstream chat session when persistence is off (legacy behavior). (#2942)
      const cleanupFn = persistSession
        ? async () => {}
        : () => deleteSessionOnDeepSeek(accessToken, sessionId);

      const clientModel =
        typeof model === "string" && model.trim()
          ? model.trim()
          : "deepseek-web";

      // Tool-call translation: buffer the full reply and parse <tool> blocks into
      // OpenAI tool_calls. Buffering (even for stream clients) is acceptable because
      // tool invocations are short and need the complete block to parse. (#2820)
      if (hasTools) {
        const { content, reasoningContent } = await collectSSEContent(
          resp.body!,
          clientModel,
          thinkingEnabled,
        );
        await cleanupFn();
        const { content: cleanedContent, toolCalls } = parseDeepSeekToolCalls(
          content,
          `call-${Date.now()}`,
          requestedTools,
        );
        return buildToolAwareResult({
          stream: stream !== false,
          clientModel,
          content: cleanedContent,
          reasoningContent,
          toolCalls,
          reqHeaders,
          requestPayload,
        });
      }

      if (stream !== false) {
        const openaiStream = transformSSE(
          resp.body!,
          clientModel,
          thinkingEnabled,
        );
        const wrappedStream = wrapStreamWithCleanup(openaiStream, cleanupFn);
        return {
          response: new Response(wrappedStream, {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
            },
          }),
          url: COMPLETION_URL,
          headers: reqHeaders,
          transformedBody: requestPayload,
        };
      }

      const { content, reasoningContent } = await collectSSEContent(
        resp.body!,
        clientModel,
        thinkingEnabled,
      );
      await cleanupFn();
      const message: Record<string, string> = { role: "assistant", content };
      if (reasoningContent) message.reasoning_content = reasoningContent;
      const openaiResponse = {
        id: `chatcmpl-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: model || modelType,
        choices: [
          {
            index: 0,
            message,
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
      return {
        response: new Response(JSON.stringify(openaiResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
        url: COMPLETION_URL,
        headers: reqHeaders,
        transformedBody: requestPayload,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log?.error?.("DEEPSEEK-WEB", `Execute failed: ${msg}`);

      if (err instanceof DOMException && err.name === "AbortError") {
        return {
          response: errorResponse(499, "Request cancelled"),
          url: COMPLETION_URL,
          headers: {},
          transformedBody: body,
        };
      }

      return {
        response: errorResponse(
          502,
          `DeepSeek error: ${sanitizeErrorMessage(msg)}`,
        ),
        url: COMPLETION_URL,
        headers: {},
        transformedBody: body,
      };
    }
  }
}

export const deepseekWebExecutor = new DeepSeekWebExecutor();

// Re-export for auto-refresh executor and tests
export { acquireAccessToken, tokenCache, sessionCache };
