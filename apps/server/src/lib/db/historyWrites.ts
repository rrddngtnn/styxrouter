import type { SqliteAdapter } from "./adapters/types.ts";
import { applyTokenDelta } from "./tokenLimitQueries.ts";

// Fixed projections, never the raw usage object, provider row, headers or payloads.
export interface UsageWrite {
  provider: string | null;
  model: string | null;
  connectionId: string | null;
  accountKey: string;
  accountLabel: string;
  accountLabelPriority: number;
  apiKeyId: string | null;
  apiKeyName: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  reasoning: number;
  serviceTier: string;
  status: string | null;
  success: number;
  latency: number;
  ttft: number;
  errorCode: string | null;
  comboStrategy: string | null;
  endpoint: string | null;
  timestamp: string;
  countTokensAt: number | null;
}

export function writeUsage(db: SqliteAdapter, entry: UsageWrite) {
  // Reserve the writer before the dedup read: a DEFERRED read -> write upgrade
  // can fail immediately with SQLITE_BUSY_SNAPSHOT after a concurrent commit.
  return db.immediate(() => {
    const existing = db.prepare(`SELECT id, endpoint FROM usage_history
      WHERE timestamp = ?
        AND COALESCE(provider, '') = COALESCE(?, '')
        AND COALESCE(model, '') = COALESCE(?, '')
        AND COALESCE(connection_id, '') = COALESCE(?, '')
        AND COALESCE(api_key_id, '') = COALESCE(?, '')
        AND tokens_input = ? AND tokens_output = ?
      ORDER BY id DESC LIMIT 1`).get(entry.timestamp, entry.provider, entry.model,
        entry.connectionId, entry.apiKeyId, entry.input, entry.output) as { id: number; endpoint: string | null } | undefined;
    if (existing) {
      if (!existing.endpoint && entry.endpoint) {
        db.prepare("UPDATE usage_history SET endpoint = ? WHERE id = ?").run(entry.endpoint, existing.id);
      }
      return { inserted: false, counters: [] };
    }

    const counters = entry.success && entry.apiKeyId && entry.countTokensAt !== null
      ? applyTokenDelta(db, entry.apiKeyId, entry.provider ?? "", entry.model ?? "",
          entry.input + entry.output + entry.reasoning, entry.countTokensAt)
      : [];
    db.prepare(`INSERT INTO usage_history (provider, model, connection_id, account_key, account_label,
      account_label_priority, api_key_id, api_key_name, tokens_input, tokens_output,
      tokens_cache_read, tokens_cache_creation, tokens_reasoning, service_tier, status, success,
      latency_ms, ttft_ms, error_code, combo_strategy, endpoint, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(entry.provider, entry.model, entry.connectionId, entry.accountKey, entry.accountLabel,
        entry.accountLabelPriority, entry.apiKeyId, entry.apiKeyName, entry.input, entry.output,
        entry.cacheRead, entry.cacheCreation, entry.reasoning, entry.serviceTier, entry.status, entry.success,
        entry.latency, entry.ttft, entry.errorCode, entry.comboStrategy, entry.endpoint, entry.timestamp);
    return { inserted: true, counters };
  });
}

export interface CallLogSummary {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  model: string;
  requestedModel: string | null;
  provider: string;
  account: string;
  connectionId: string | null;
  duration: number;
  tokensIn: number;
  tokensOut: number;
  tokensCacheRead: number | null;
  tokensCacheCreation: number | null;
  tokensReasoning: number | null;
  tokensCompressed: number | null;
  reasoningSource: string | null;
  reasoningChars: number | null;
  cacheSource: string;
  requestType: string | null;
  sourceFormat: string | null;
  targetFormat: string | null;
  apiKeyId: string | null;
  apiKeyName: string | null;
  comboName: string | null;
  comboStepId: string | null;
  comboExecutionKey: string | null;
  correlationId: string | null;
  modelPinned: number;
  sessionTag: string | null;
  responseId: string | null;
  errorType: string | null;
  errorSummary: string | null;
  detailState: string;
  artifactRelPath: string | null;
  artifactSizeBytes: number | null;
  artifactSha256: string | null;
  hasRequestBody: number;
  hasResponseBody: number;
  hasPipelineDetails: number;
  requestSummary: string | null;
}

export function writeCallLog(db: SqliteAdapter, summary: CallLogSummary): void {
  db.prepare(`INSERT INTO call_logs (
      id, timestamp, method, path, status, model, requested_model, provider,
      account, connection_id, duration, tokens_in, tokens_out,
      tokens_cache_read, tokens_cache_creation, tokens_reasoning, tokens_compressed,
      reasoning_source, reasoning_chars,
      cache_source, request_type, source_format, target_format, api_key_id, api_key_name,
      combo_name, combo_step_id, combo_execution_key, error_summary, detail_state,
      artifact_relpath, artifact_size_bytes, artifact_sha256,
      has_request_body, has_response_body, has_pipeline_details, request_summary,
      correlation_id, model_pinned, session_tag, response_id, error_type
    ) VALUES (
      @id, @timestamp, @method, @path, @status, @model, @requestedModel, @provider,
      @account, @connectionId, @duration, @tokensIn, @tokensOut,
      @tokensCacheRead, @tokensCacheCreation, @tokensReasoning, @tokensCompressed,
      @reasoningSource, @reasoningChars,
      @cacheSource, @requestType, @sourceFormat, @targetFormat, @apiKeyId, @apiKeyName,
      @comboName, @comboStepId, @comboExecutionKey, @errorSummary, @detailState,
      @artifactRelPath, @artifactSizeBytes, @artifactSha256,
      @hasRequestBody, @hasResponseBody, @hasPipelineDetails, @requestSummary,
      @correlationId, @modelPinned, @sessionTag, @responseId, @errorType
    )`).run(summary);
}
