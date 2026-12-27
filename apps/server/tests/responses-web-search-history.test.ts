import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { openaiResponsesToOpenAIRequest } from "../open-sse/translator/request/openai-responses";

test("replayed Responses-only history items do not block a Chat Completions target", () => {
  const replayOnlyTypes = [
    "web_search_call",
    "file_search_call",
    "computer_call",
    "computer_call_output",
    "image_generation_call",
    "local_shell_call",
    "local_shell_call_output",
    "shell_call",
    "shell_call_output",
    "mcp_call",
    "response_configuration_update",
    "compaction",
    "item_reference",
  ];
  const out = openaiResponsesToOpenAIRequest("claude-opus-5-6", {
    tools: [{ type: "web_search" }, { type: "function", name: "lookup", parameters: { type: "object" } }],
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "search it" }] },
      ...replayOnlyTypes.map((type) => ({ type, id: `${type}_1`, status: "completed" })),
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "found it" }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "and then?" }] },
    ],
  }, true, {}) as { messages: Array<{ role: string }> };
  expect(out.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(out.messages)).not.toMatch(/web_search_call|file_search_call|computer_call|mcp_call/);
});

test("unknown Responses input item types still fail closed", () => {
  expect(() => openaiResponsesToOpenAIRequest("claude-opus-5-6", {
    input: [{ type: "future_hosted_tool_call" }],
  }, true, {})).toThrow("future_hosted_tool_call");
});
