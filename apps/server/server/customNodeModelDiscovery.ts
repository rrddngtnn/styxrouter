import { ANTHROPIC_VERSION_HEADER } from "../open-sse/config/anthropicHeaders.ts";
import { joinBaseUrlAndPath } from "../open-sse/services/claudeCodeCompatible.ts";
import { normalizeSyncedAvailableModels, type SyncedAvailableModel } from "../src/lib/db/models/synced.ts";
import { parseAndValidateNonMetadataUrl, parseAndValidatePublicUrl } from "../src/shared/network/outboundUrlGuard.ts";
import { getProviderValidationGuard } from "../src/shared/network/outboundUrlGuardPolicy.ts";

export type CustomNodeSyncError = {
  http: 409 | 422 | 502;
  body: Record<string, unknown>;
};

export type CustomNodeSyncOutcome =
  | { ok: true; models: SyncedAvailableModel[] }
  | { ok: false; error: CustomNodeSyncError };

const FORBIDDEN_HEADER_NAMES = new Set(["host", "content-length", "transfer-encoding", "connection"]);

function positiveSafeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function mapCustomNodeModel(raw: unknown, node: Record<string, unknown>): Record<string, unknown> {
  const m = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const id = typeof m.id === "string" ? m.id.trim() : "";
  const displayName =
    typeof m.name === "string" && m.name.trim()
      ? m.name.trim()
      : typeof m.display_name === "string" && m.display_name.trim()
        ? m.display_name.trim()
        : id;
  const caps =
    m.capabilities && typeof m.capabilities === "object" && !Array.isArray(m.capabilities)
      ? (m.capabilities as Record<string, any>)
      : undefined;
  const arch =
    m.architecture && typeof m.architecture === "object" && !Array.isArray(m.architecture)
      ? (m.architecture as Record<string, any>)
      : undefined;

  const inputLimit =
    positiveSafeInt(m.context_length) ??
    positiveSafeInt(m.context_window) ??
    positiveSafeInt(m.max_input_tokens) ??
    positiveSafeInt(m.inputTokenLimit) ??
    positiveSafeInt(caps?.contextWindow);
  const outputLimit =
    positiveSafeInt(m.max_completion_tokens) ??
    positiveSafeInt(m.max_output_tokens) ??
    positiveSafeInt(m.max_tokens) ??
    positiveSafeInt(m.outputTokenLimit) ??
    positiveSafeInt(caps?.maxOutput);

  const archInputs: unknown[] = Array.isArray(arch?.input_modalities) ? arch.input_modalities : [];
  const supportsVision =
    typeof m.supportsVision === "boolean"
      ? m.supportsVision
      : typeof caps?.vision === "boolean"
        ? caps.vision
        : typeof caps?.image_input?.supported === "boolean"
          ? caps.image_input.supported
          : archInputs.includes("image")
            ? true
            : undefined;
  const supportsTools =
    typeof m.supportsTools === "boolean"
      ? m.supportsTools
      : typeof caps?.tools === "boolean"
        ? caps.tools
        : typeof caps?.tool_calling === "boolean"
          ? caps.tool_calling
          : undefined;
  const supportsThinking =
    typeof m.supportsThinking === "boolean"
      ? m.supportsThinking
      : typeof caps?.reasoning === "boolean"
        ? caps.reasoning
        : typeof caps?.thinking === "boolean"
          ? caps.thinking
          : typeof caps?.thinking?.supported === "boolean"
            ? caps.thinking.supported
            : undefined;
  const supportsVideo =
    typeof m.supportsVideo === "boolean"
      ? m.supportsVideo
      : typeof caps?.videoInput === "boolean"
        ? caps.videoInput
        : archInputs.includes("video")
          ? true
          : undefined;

  const apiType = typeof node.apiType === "string" ? node.apiType : "chat";
  const isAnthropic = node.type === "anthropic-compatible";
  const apiFormat = isAnthropic
    ? "chat-completions"
    : apiType === "responses"
      ? "responses"
      : apiType === "embeddings"
        ? "embeddings"
        : apiType === "rerank"
          ? "rerank"
          : apiType === "audio-transcriptions"
            ? "audio-transcriptions"
            : apiType === "audio-speech"
              ? "audio-speech"
              : apiType === "images-generations"
                ? "images-generations"
                : "chat-completions";
  const supportedEndpoints = isAnthropic
    ? ["chat", "messages"]
    : apiType === "responses"
      ? ["chat", "responses"]
      : apiType === "embeddings"
        ? ["embeddings"]
        : apiType === "rerank"
          ? ["rerank"]
          : apiType === "audio-transcriptions"
            ? ["audio-transcriptions"]
            : apiType === "audio-speech"
              ? ["audio-speech"]
              : apiType === "images-generations"
                ? ["images-generations"]
                : ["chat"];

  return {
    id,
    name: displayName,
    apiFormat,
    ...(isAnthropic ? { targetFormat: "claude", upstreamProtocol: "anthropic" } : {}),
    supportedEndpoints,
    ...(inputLimit !== undefined ? { inputTokenLimit: inputLimit } : {}),
    ...(outputLimit !== undefined ? { outputTokenLimit: outputLimit } : {}),
    ...(supportsVision !== undefined ? { supportsVision } : {}),
    ...(supportsTools !== undefined ? { supportsTools } : {}),
    ...(supportsThinking !== undefined ? { supportsThinking } : {}),
    ...(supportsVideo !== undefined ? { supportsVideo } : {}),
  };
}

export async function discoverCustomNodeModels(
  node: Record<string, unknown>,
  conn: Record<string, unknown>,
  options: { fetch?: typeof fetch; signal?: AbortSignal; chatOnly?: boolean } = {}
): Promise<CustomNodeSyncOutcome> {
  if (node.type !== "openai-compatible" && node.type !== "anthropic-compatible") {
    return { ok: false, error: { http: 422, body: { error: "Model sync is not supported for this provider" } } };
  }
  if (conn.isActive === false) {
    return { ok: false, error: { http: 409, body: { error: "Connection is inactive" } } };
  }
  const apiKey = typeof conn.apiKey === "string" ? conn.apiKey.trim() : "";
  if (!apiKey) {
    return { ok: false, error: { http: 409, body: { error: "Connection requires authentication" } } };
  }
  const baseUrl = typeof node.baseUrl === "string" ? node.baseUrl.trim() : "";
  if (!baseUrl) {
    return { ok: false, error: { http: 422, body: { error: "Custom provider baseUrl is missing" } } };
  }
  const modelsPath =
    typeof node.modelsPath === "string" && node.modelsPath.trim() ? node.modelsPath.trim() : "/models";
  const url = joinBaseUrlAndPath(baseUrl, modelsPath);

  const guard = getProviderValidationGuard();
  if (guard === "public-only") parseAndValidatePublicUrl(url);
  else if (guard === "block-metadata") parseAndValidateNonMetadataUrl(url);

  const headers: Record<string, string> = {};
  if (node.customHeaders && typeof node.customHeaders === "object" && !Array.isArray(node.customHeaders)) {
    for (const [k, v] of Object.entries(node.customHeaders as Record<string, unknown>)) {
      if (typeof v === "string" && k.trim() && !FORBIDDEN_HEADER_NAMES.has(k.trim().toLowerCase())) {
        headers[k.trim()] = v;
      }
    }
  }
  headers["Accept"] = "application/json";
  headers["User-Agent"] = "StyxRouter/1.0";
  if (node.type === "anthropic-compatible") {
    headers["x-api-key"] = apiKey;
    if (!Object.keys(headers).some((k) => k.toLowerCase() === "anthropic-version")) {
      headers["anthropic-version"] = ANTHROPIC_VERSION_HEADER;
    }
  } else {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const signal = options.signal
    ? AbortSignal.any([AbortSignal.timeout(20000), options.signal])
    : AbortSignal.timeout(20000);

  const response = await (options.fetch ?? globalThis.fetch)(url, {
    method: "GET",
    headers,
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    return {
      ok: false,
      error: {
        http: 502,
        body: { error: "Upstream model catalog request failed", upstreamStatus: response.status },
      },
    };
  }
  const text = await response.text();
  if (text.length > 4_000_000) {
    return { ok: false, error: { http: 502, body: { error: "Upstream model catalog is empty or malformed" } } };
  }
  let payload: any;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, error: { http: 502, body: { error: "Upstream model catalog is empty or malformed" } } };
  }
  if (
    !Array.isArray(payload?.data) ||
    payload.data.length === 0 ||
    payload.data.length > 5000 ||
    payload.data.some((m: any) => typeof m?.id !== "string" || !m.id.trim() || m.id.trim().length > 200)
  ) {
    return { ok: false, error: { http: 502, body: { error: "Upstream model catalog is empty or malformed" } } };
  }

  const activeItems = payload.data.filter((m: any) =>
    m.lifecycle !== "retired" && (!options.chatOnly || m.supports_chat_completions !== false)
  );
  const mapped = activeItems.map((m: any) => mapCustomNodeModel(m, node));
  const normalized = normalizeSyncedAvailableModels(mapped, String(node.id));
  if (!normalized.length) {
    return { ok: false, error: { http: 502, body: { error: "Upstream model catalog has no usable models" } } };
  }
  return { ok: true, models: normalized };
}
