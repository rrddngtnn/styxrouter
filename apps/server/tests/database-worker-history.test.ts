import "./helpers/require-isolated-runner";
import "./helpers/test-secrets";
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { closeDbInstance, getDbInstance } from "../src/lib/db/core";
import { databaseJobStats, drainDatabaseJobs } from "../src/lib/db/jobQueue";
import { waitForUsageWrites } from "../src/lib/db/pendingUsage";
import { getWindowUsage, upsertTokenLimit } from "../src/lib/db/tokenLimits";
import { checkTokenLimits } from "../open-sse/services/tokenLimitCounter";
import { createApiKey } from "../src/lib/db/apiKeys";
import { resolvePreviousResponseState } from "../src/lib/db/responsesContinuationStore";
import { enforceApiKeyPolicy } from "../src/shared/utils/apiKeyPolicy";
import { onUsageRecorded } from "../src/lib/usage/usageEvents";
import { saveRequestUsage } from "../src/lib/usage/usageHistory";
import { closeCallLogSaves, saveCallLog, waitForResponseSave } from "../src/lib/usage/callLogs";
import { recordNonStreamingUsageStats } from "../open-sse/handlers/chatCore/nonStreamingUsageStats";
import { recordStreamingUsageStats } from "../open-sse/handlers/chatCore/streamingUsageStats";
import { analyticsSnapshot } from "../src/lib/db/usageAnalytics/cache";

afterAll(async () => {
  await closeCallLogSaves();
  await drainDatabaseJobs();
  closeDbInstance({ checkpointMode: null });
});

test("a cold window counts the first receipt once; retry backfills without another charge or event", async () => {
  const db = getDbInstance();
  const apiKeyId = "limit-a";
  const limit = upsertTokenLimit({ apiKeyId, scopeType: "global", tokenLimit: 50 });
  const scoped = upsertTokenLimit({ apiKeyId, scopeType: "provider", scopeValue: "alpha", tokenLimit: 500 });
  const other = upsertTokenLimit({ apiKeyId, scopeType: "model", scopeValue: "different", tokenLimit: 500 });
  expect(checkTokenLimits(apiKeyId)).toBeNull();
  const before = databaseJobStats().completed;
  const revision = analyticsSnapshot(true)?.revision;
  const events: string[] = [];
  const off = onUsageRecorded((provider, connection) => events.push(`${provider}/${connection}`));
  try {
    await recordNonStreamingUsageStats({ input: 10, output: 20 }, {
      provider: "alpha", model: "m", apiKeyInfo: { id: apiKeyId }, connectionId: "account-a",
      traceEnabled: false, effectiveServiceTier: "standard", isCombo: false, comboStrategy: null, startTime: Date.now(),
    });
    expect(analyticsSnapshot(true)?.revision).not.toBe(revision);
    expect(getWindowUsage(limit)).toBe(30);
    expect(checkTokenLimits(apiKeyId)).toBeNull();
    const { timestamp } = db.prepare("SELECT timestamp FROM usage_history WHERE api_key_id = ?").get(apiKeyId) as any;
    const retry = { timestamp, apiKeyId, provider: "alpha", model: "m", connectionId: "account-a",
      tokens: { input: 10, output: 20 }, endpoint: "/v1/messages" };
    await saveRequestUsage(retry, true);
    expect(db.prepare("SELECT endpoint FROM usage_history WHERE api_key_id = ?").all(apiKeyId))
      .toEqual([{ endpoint: "/v1/messages" }]);
    expect(events).toEqual(["alpha/account-a"]);
    await saveRequestUsage({ ...retry, tokens: { input: 12, output: 6, reasoning: 3, cacheRead: 7 } }, true);
    expect(getWindowUsage(limit)).toBe(51);
    expect(getWindowUsage(scoped)).toBe(51);
    expect(getWindowUsage(other)).toBe(0);
    expect(checkTokenLimits(apiKeyId)?.tokensUsed).toBe(51);
    expect(events).toHaveLength(2);
    expect(databaseJobStats().completed).toBe(before + 3);
  } finally { off(); }
});

test("stream accounting waits off-thread, fences only the matching key and seeds prior history", async () => {
  const db = getDbInstance();
  const key = await createApiKey("worker-ledger", "fixture");
  const limit = upsertTokenLimit({ apiKeyId: key.id, scopeType: "global", tokenLimit: 13 });
  await saveRequestUsage({ apiKeyId: key.id, provider: "alpha", model: "m", tokens: { input: 5 } });
  const request = new Request("http://localhost/v1/messages", { headers: { authorization: `Bearer ${key.key}` } });
  const competitor = new Database(db.name);
  competitor.exec("BEGIN IMMEDIATE");
  let settled = false;
  const ctx = { provider: "alpha", model: "m", streamStatus: 200, ttft: 1, startTime: Date.now(), streamErrorCode: null,
    apiKeyInfo: key, connectionId: null, effectiveServiceTier: "standard" as const, isCombo: false, comboStrategy: null };
  recordStreamingUsageStats({ input: 7, output: 1 }, ctx);
  const policy = enforceApiKeyPolicy(request, null).finally(() => { settled = true; });
  try {
    await waitForUsageWrites("unrelated");
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(settled).toBe(false);
    expect(databaseJobStats().running).toBe("usage");
    expect(getWindowUsage(limit)).toBe(0);
  } finally {
    competitor.exec("ROLLBACK");
    competitor.close();
  }
  expect((await policy).rejection?.status).toBe(429);
  expect(getWindowUsage(limit)).toBe(13);
  recordStreamingUsageStats({ input: 2, output: 1 }, { ...ctx, streamStatus: 500 });
  await waitForUsageWrites(key.id);
  expect(getWindowUsage(limit)).toBe(13);
  expect(db.prepare("SELECT success FROM usage_history WHERE api_key_id = ? ORDER BY id").all(key.id))
    .toEqual([{ success: 1 }, { success: 1 }, { success: 0 }]);
}, 15000);

test("a failed insert rolls back the counter and fails a dependent read", async () => {
  const db = getDbInstance();
  const apiKeyId = "limit-failure";
  const limit = upsertTokenLimit({ apiKeyId, scopeType: "global", tokenLimit: 9 });
  db.exec(`CREATE TRIGGER fail_usage BEFORE INSERT ON usage_history
    WHEN NEW.api_key_id = 'limit-failure' BEGIN SELECT RAISE(ABORT, 'private value'); END`);
  try {
    const save = saveRequestUsage({ apiKeyId, tokens: { input: 8 } }, true);
    expect(await waitForUsageWrites(apiKeyId).catch(e => e.message)).toBe("Database job failed");
    await save;
    expect(getWindowUsage(limit)).toBe(0);
    expect(db.prepare("SELECT id FROM usage_history WHERE api_key_id = ?").get(apiKeyId)).toBeUndefined();
  } finally { db.exec("DROP TRIGGER fail_usage"); }
});

test("call-log summaries keep no-log and previous_response_id boundaries", async () => {
  const db = getDbInstance();
  const before = databaseJobStats().completed;
  const log = { id: "recorded", apiKeyId: "key-a", responseId: "resp_fixture", status: 200,
    requestBody: { message: "private fixture" }, path: "/v1/responses?api_key=hidden",
    pipelinePayloads: { providerRequest: { body: { input: ["first"] } }, clientResponse: { output: ["second"] } } };
  const save = saveCallLog(log);
  await waitForResponseSave(log.responseId, log.apiKeyId);
  expect(resolvePreviousResponseState(log.responseId, "key-b")).toBeNull();
  expect(resolvePreviousResponseState(log.responseId, log.apiKeyId)).toEqual({ input: ["first"], output: ["second"] });
  await save;
  await saveCallLog({ ...log, id: "omitted", responseId: "resp_omitted", noLog: true });
  const rows = db.prepare("SELECT * FROM call_logs WHERE id IN ('recorded','omitted') ORDER BY id").all();
  expect(rows[0]).toMatchObject({ id: "omitted", detail_state: "none", artifact_relpath: null, has_request_body: 0 });
  expect(JSON.stringify(rows)).not.toContain("private fixture");
  expect(JSON.stringify(rows)).not.toContain("hidden");
  expect(databaseJobStats().completed).toBe(before + 2);
}, 15000);
