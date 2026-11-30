import { expect, test } from "bun:test";
import { createSSEStream } from "../open-sse/utils/stream";
import { FORMATS } from "../open-sse/translator/formats";
import "../open-sse/translator/index";

const enc = new TextEncoder();

async function runTranslatedAntigravityToOpenAI(frames: unknown[]): Promise<string> {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (const frame of frames) {
        c.enqueue(enc.encode(`data: ${JSON.stringify(frame)}\n\n`));
      }
      c.close();
    },
  });
  return await new Response(
    source.pipeThrough(
      createSSEStream({
        mode: "translate",
        targetFormat: FORMATS.ANTIGRAVITY,
        sourceFormat: FORMATS.OPENAI,
        provider: "antigravity",
        model: "gemini-4-neon-medium",
      })
    )
  ).text();
}

function parseOpenAIChunks(sse: string): Array<Record<string, unknown>> {
  const chunks: Array<Record<string, unknown>> = [];
  for (const line of sse.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    chunks.push(JSON.parse(payload));
  }
  return chunks;
}

test("translate mode synthesizes terminal finish_reason before [DONE] when upstream omits finishReason", async () => {
  const out = await runTranslatedAntigravityToOpenAI([
    {
      response: {
        responseId: "resp_1",
        modelVersion: "gemini-4-neon-medium",
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: "thinking step...", thought: true }],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 155963,
          thoughtsTokenCount: 3589,
          totalTokenCount: 159552,
        },
      },
    },
  ]);

  const chunks = parseOpenAIChunks(out);
  const finishChunks = chunks.filter(
    (c) => (c.choices as Array<{ finish_reason?: unknown }> | undefined)?.[0]?.finish_reason != null
  );
  expect(finishChunks).toHaveLength(1);
  expect((finishChunks[0].choices as Array<{ finish_reason: string }>)[0].finish_reason).toBe(
    "stop"
  );
  expect((finishChunks[0].usage as { prompt_tokens?: number } | undefined)?.prompt_tokens).toBe(
    155963
  );

  const doneIdx = out.indexOf("data: [DONE]");
  const finishIdx = out.indexOf('"finish_reason":"stop"');
  expect(doneIdx).toBeGreaterThan(finishIdx);
  expect((out.match(/data: \[DONE\]/g) || []).length).toBe(1);
});

test("translate mode synthesizes finish_reason tool_calls when tool calls streamed without upstream finishReason", async () => {
  const out = await runTranslatedAntigravityToOpenAI([
    {
      response: {
        responseId: "resp_tc",
        modelVersion: "gemini-4-neon-medium",
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ functionCall: { name: "read", args: { path: "/tmp/a" } } }],
            },
          },
        ],
      },
    },
  ]);

  const chunks = parseOpenAIChunks(out);
  const finishChunks = chunks.filter(
    (c) => (c.choices as Array<{ finish_reason?: unknown }> | undefined)?.[0]?.finish_reason != null
  );
  expect(finishChunks).toHaveLength(1);
  expect((finishChunks[0].choices as Array<{ finish_reason: string }>)[0].finish_reason).toBe(
    "tool_calls"
  );
});

test("translate mode does not duplicate finish_reason when upstream already sent STOP", async () => {
  const out = await runTranslatedAntigravityToOpenAI([
    {
      response: {
        responseId: "resp_ok",
        modelVersion: "gemini-4-neon-medium",
        candidates: [
          {
            content: { role: "model", parts: [{ text: "hello" }] },
            finishReason: "STOP",
          },
        ],
      },
    },
  ]);

  const chunks = parseOpenAIChunks(out);
  const finishChunks = chunks.filter(
    (c) => (c.choices as Array<{ finish_reason?: unknown }> | undefined)?.[0]?.finish_reason != null
  );
  expect(finishChunks).toHaveLength(1);
  expect((finishChunks[0].choices as Array<{ finish_reason: string }>)[0].finish_reason).toBe(
    "stop"
  );
});

test("translate mode does not append stop after promptFeedback content_filter finish_reason", async () => {
  const out = await runTranslatedAntigravityToOpenAI([
    {
      response: {
        responseId: "resp_pf",
        modelVersion: "gemini-4-neon-medium",
        promptFeedback: { blockReason: "SAFETY" },
      },
    },
  ]);

  const chunks = parseOpenAIChunks(out);
  const finishChunks = chunks.filter(
    (c) => (c.choices as Array<{ finish_reason?: unknown }> | undefined)?.[0]?.finish_reason != null
  );
  expect(finishChunks).toHaveLength(1);
  expect((finishChunks[0].choices as Array<{ finish_reason: string }>)[0].finish_reason).toBe(
    "content_filter"
  );
});
