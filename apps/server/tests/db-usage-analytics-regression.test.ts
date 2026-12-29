import { afterAll, describe, expect, test } from "bun:test";
import { buildUnifiedSource, getProviderDailyUsageRows } from "../src/lib/db/usageAnalytics";
import { closeDbInstance, getDbInstance } from "../src/lib/db/core";
import { analyticsSnapshot } from "../src/lib/db/usageAnalytics/cache";

afterAll(() => closeDbInstance({ checkpointMode: null }));

describe("usage analytics across raw and rolled-up storage", () => {
  test("revision tracking is scoped to report inputs and respects rollback", () => {
    const db = getDbInstance();
    const stamp = (overview: boolean) => analyticsSnapshot(overview)?.revision;
    const start = stamp(true), full = stamp(false);
    expect(start).toBeDefined();
    expect(full).toBeDefined();
    db.prepare("INSERT INTO key_value VALUES ('providerLimitsCache', 'test:one', '{}')").run();
    expect(stamp(true)).toBe(start);
    expect(stamp(false)).toBe(full);
    db.prepare("INSERT INTO call_logs (id,timestamp) VALUES ('fixture',?)").run(new Date().toISOString());
    expect(stamp(false)).not.toBe(full);
    expect(stamp(true)).toBe(start);
    const change = () => db.prepare("UPDATE key_value SET namespace='pricing' WHERE key='test:one'").run();
    expect(() => db.transaction(() => {
      change();
      expect(analyticsSnapshot(true)).toBeNull();
      throw new Error('rollback fixture');
    })()).toThrow('rollback fixture');
    expect(stamp(true)).toBe(start);
    change();
    expect(stamp(true)).not.toBe(start);
    const priced = stamp(true);
    db.prepare("INSERT INTO usage_history(timestamp,provider,model) VALUES (?, 'test', 'fixture')").run(new Date().toISOString());
    expect(stamp(true)).not.toBe(priced);
    db.prepare("DELETE FROM usage_history WHERE provider='test'").run();
    expect(db.prepare("SELECT name FROM main.sqlite_master WHERE name LIKE 'analytics_%'").all()).toEqual([]);
  });
  test("provider daily request totals sum rolled-up request counts", () => {
    const db = getDbInstance();
    db.prepare("INSERT INTO usage_history (provider, model, tokens_input, tokens_output, timestamp) VALUES (?, ?, ?, ?, ?)")
      .run("openai", "gpt-test", 1, 1, "2026-01-02T12:00:00.000Z");
    db.prepare("INSERT INTO daily_usage_summary (date, provider, model, total_requests, total_input_tokens, total_output_tokens) VALUES (?, ?, ?, ?, ?, ?)")
      .run("2025-12-01", "openai", "gpt-test", 7, 7, 7);
    const { unifiedSource, unifiedParams } = buildUnifiedSource({
      sinceIso: null,
      untilIso: null,
      rawCutoffDate: "2026-01-01",
      apiKeyWhere: "",
      apiKeyParams: {},
    });
    expect(getProviderDailyUsageRows(unifiedSource, unifiedParams)).toEqual([
      expect.objectContaining({ date: "2026-01-02", requests: 1 }),
      expect.objectContaining({ date: "2025-12-01", requests: 7 }),
    ]);
  });
});
