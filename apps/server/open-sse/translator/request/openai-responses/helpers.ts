// Pure shared primitives for the OpenAI Responses <-> Chat Completions request
// translators. Extracted verbatim from openai-responses.ts (no host imports).

import { supportsClaudeMaxEffort } from "../../../config/providerModels.ts";
import { getCodexDefaultEffortTiers } from "../../../executors/codex/reasoningSuffix.ts";

export type JsonRecord = Record<string, unknown>;
export const RESPONSES_STORE_MARKER = "_styxResponsesStore";
export const COPILOT_REASONING_SUMMARY_MARKER = "_styxCopilotReasoningSummary";

// Forward-compatible regex: matches web_search, web_search_20250305, and future versioned names.
export const WEB_SEARCH_TOOL_TYPES = /^web_search/;
export const X_SEARCH_TOOL_TYPES = /^x_search/;
// tool_search is a Responses API built-in sent by newer Codex clients; it has no Chat Completions
// equivalent and must be silently dropped (not rejected with 400).
export const TOOL_SEARCH_TOOL_TYPES = /^tool_search/;
// image_generation is a Responses API hosted tool that Codex Desktop injects into every request
// (even text-only ones); it has no Chat Completions equivalent and must be silently dropped (#2950).
export const IMAGE_GENERATION_TOOL_TYPES = /^image_generation/;

// Responses output/input items that can be replayed by a client but have no
// Chat Completions representation. Their useful result is either already in a
// neighboring assistant message or requires a hosted/local tool that the Chat
// target cannot execute. Drop these history markers instead of rejecting the
// whole next turn. Keep actual function/custom calls out: those have a direct
// Chat tool-call mapping below.
export const REPLAY_ONLY_RESPONSES_ITEM_TYPES = new Set([
  "web_search_call",
  "file_search_call",
  "computer_call",
  "computer_call_output",
  "image_generation_call",
  "code_interpreter_call",
  "local_shell_call",
  "local_shell_call_output",
  "shell_call",
  "shell_call_output",
  "mcp_call",
  "mcp_list_tools",
  "mcp_approval_request",
  "mcp_approval_response",
  "response_configuration_update",
  "compaction",
  "compaction_trigger",
  "item_reference",
  "program",
  "program_output",
  "response_reasoning_deadline",
  "response_current_time_reminder",
  "response_clock_call",
  "response_clock_call_output",
]);

// GPT-5 output verbosity: `verbosity` on Chat Completions, `text.verbosity` on the
// Responses API. Only these three levels are valid upstream; anything else is dropped.
export const VERBOSITY_LEVELS = new Set(["low", "medium", "high"]);
export function normalizeVerbosity(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const level = value.toLowerCase();
  return VERBOSITY_LEVELS.has(level) ? level : undefined;
}

export function toRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

// The Responses API rejects call_id values longer than 64 characters (9router#396).
// Clamp deterministically so a function_call and its matching function_call_output keep
// the same id and stay paired through the orphaned-output filter below.
export const MAX_CALL_ID_LEN = 64;
export function clampCallId(id: string): string {
  return id.length > MAX_CALL_ID_LEN ? id.slice(0, MAX_CALL_ID_LEN) : id;
}

export function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function toString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function imageUrlToText(value: unknown): string {
  if (typeof value === "string") return value;
  const record = toRecord(value);
  return toString(record.url);
}

const CODEX_GPT_5_6_MODEL_PATTERN =
  /^gpt-5\.6-(?:sol|terra|luna)(?:-(?:none|low|medium|high|xhigh|max|ultra))?$/;
const KIRO_GPT_5_6_MODEL_PATTERN =
  /^(?:kiro|kr)\/gpt-5\.6-(?:sol|terra|luna)(?:-(?:none|low|medium|high|xhigh|max))?$/;

function supportsNativeMaxReasoningEffort(model: unknown): boolean {
  const normalizedModel = toString(model)
    .trim()
    .toLowerCase()
    .replace(/^(?:codex|cx)\//, "");
  // Claude's `max` is its own tier above `xhigh`, so it must survive the Responses API too.
  if (/^(?:(?:claude|cc|anthropic)\/)?claude-/.test(toString(model).trim().toLowerCase())) {
    return supportsClaudeMaxEffort(normalizedModel);
  }
  return (
    CODEX_GPT_5_6_MODEL_PATTERN.test(normalizedModel) ||
    getCodexDefaultEffortTiers(normalizedModel).includes("max") ||
    KIRO_GPT_5_6_MODEL_PATTERN.test(toString(model).trim().toLowerCase())
  );
}

export function normalizeResponsesReasoningEffort(value: unknown, model?: unknown): string {
  const effort = toString(value).toLowerCase();
  if (effort !== "max") return effort;
  return supportsNativeMaxReasoningEffort(model) ? "max" : "xhigh";
}

export function shouldRequestClaudeSummarizedThinking(value: unknown): boolean {
  const summary = toString(value).toLowerCase();
  return !!summary && summary !== "off" && summary !== "none" && summary !== "disabled";
}

export function unsupportedFeature(
  message: string
): Error & { statusCode: number; errorType: string } {
  const error = new Error(message) as Error & { statusCode: number; errorType: string };
  error.statusCode = 400;
  error.errorType = "unsupported_feature";
  return error;
}
