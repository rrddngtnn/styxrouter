import "./helpers/test-secrets";
import { beforeEach, expect, test } from "bun:test";
import { reserveOAuthSession } from "../open-sse/services/oauthSessionOccupancy";
import { registerQuotaFetcher } from "../open-sse/services/quotaPreflight";
import { setQuotaCache } from "../src/domain/quotaCache";
import { createProviderConnection, updateProviderConnection } from "../src/lib/db/providers";
import { upsertSessionAccountAffinity } from "../src/lib/db/sessionAccountAffinity";
import { updateSettings } from "../src/lib/db/settings";
import { getProviderCredentials, getProviderCredentialsWithQuotaPreflight } from "../src/sse/services/auth";
import { clearRoutingTrace, readRoutingTrace, recordRoutingTrace, withRoutingTraceRequest } from "../src/sse/services/routingDecisionTrace";

const sessionKey = "private-session-text";
const sessionAffinityTtlMs = 120_000;
const options = { sessionKey, sessionAffinityTtlMs };
const selected = () => readRoutingTrace().filter(event => event.reason === "selected");
const seed = async (provider: string, priority: number, oauth = false, preflight = false) => {
  const row = await createProviderConnection({
    provider, priority, isActive: true, name: `private-name-${priority}`,
    providerSpecificData: { quotaPreflightEnabled: preflight },
    ...(oauth ? { authType: "oauth", accessToken: `private-token-${priority}` }
      : { authType: "apikey", apiKey: `private-key-${priority}` }),
  });
  return row!.id as string;
};

beforeEach(async () => {
  clearRoutingTrace();
  await updateSettings({ fallbackStrategy: "priority", providerStrategies: {}, accountMinSpacingMs: 0, softQuotaFloorPercent: 0 });
});

test("priority, pin reuse, and an explicit pin retain the effective policy and only safe metadata", async () => {
  const provider = "openai";
  const a = await seed(provider, 1);
  const b = await seed(provider, 2);
  const select = (pin = false) => withRoutingTraceRequest(() => getProviderCredentials(provider, null, [a, b], "private-model", {
    ...options, ...(pin && { forcedConnectionId: a, explicitConnectionPin: true }),
  }));
  await select();
  expect(selected()[0]).toMatchObject({ source: "new-session-priority", effectiveStrategy: "priority", selectedPriority: 1, pinAgeMs: 0, pinTtlMs: sessionAffinityTtlMs });
  const older = "private-older-session";
  upsertSessionAccountAffinity(older, provider, b, Date.now() - 20_000, sessionAffinityTtlMs);
  await updateSettings({ providerStrategies: { openai: { fallbackStrategy: "least-used" } } });
  await getProviderCredentials(provider, null, [a, b], null, { ...options, sessionKey: older });
  expect(selected()[1]).toMatchObject({ source: "existing-session-affinity", effectiveStrategy: "least-used", selectedPriority: 2, pinTtlMs: sessionAffinityTtlMs });
  expect(selected()[1].pinAgeMs).toBeGreaterThanOrEqual(20_000);
  await select(true);
  expect(selected()[2]).toMatchObject({ source: "explicit-pin", selectedPriority: 1 });
  expect(readRoutingTrace().find(e => e.reason === "outsidePin")?.requestId).toBe(selected()[2].requestId);
  expect(selected()[2].requestId).toMatch(/^[a-f0-9]{32}$/);
  await getProviderCredentials(provider, null, [a, b], null, { sessionKey, sessionAffinityTtlMs: 0 });
  expect(selected()[3].source).toBe("account-strategy");
  expect(selected()[3]).not.toHaveProperty("pinAgeMs");
  expect(selected()[3]).not.toHaveProperty("pinTtlMs");
  for (const secret of ["private-", a, b, provider]) expect(JSON.stringify(readRoutingTrace())).not.toContain(secret);
});

test("only a displaced choice explains a cooldown or quota switch", async () => {
  const provider = "mistral";
  const a = await seed(provider, 1);
  const b = await seed(provider, 2);
  const until = new Date(Date.now() + 60_000).toISOString();
  await updateProviderConnection(b, { rateLimitedUntil: until });
  await getProviderCredentials(provider, null, [a, b], null, options);
  expect(selected()[0].source).toBe("new-session-priority");
  expect(readRoutingTrace().find(e => e.reason === "rateLimited")?.cooldownMs).toBeGreaterThan(0);
  await updateProviderConnection(b, { rateLimitedUntil: null });
  await updateProviderConnection(a, { rateLimitedUntil: until });
  await getProviderCredentials(provider, null, [a, b], null, options);
  expect(selected()[1]).toMatchObject({ source: "cooldown-failover", selectedPriority: 2, pinAgeMs: 0 });
  await updateProviderConnection(a, { rateLimitedUntil: null });
  setQuotaCache(b, provider, { session: { remainingPercentage: 0, resetAt: until } });
  await getProviderCredentials(provider, null, [a, b], null, options);
  expect(selected()[2]).toMatchObject({ source: "quota-filter", selectedPriority: 1 });
  expect(readRoutingTrace().find(e => e.reason === "quotaExhausted")?.account).toBe(selected()[1].account);
  await getProviderCredentials(provider, b, [a, b]);
  expect(selected()[3].source).toBe("priority");
});

test("OAuth capacity override is distinguished from subsequent affinity", async () => {
  const provider = "qoder";
  const busy = await seed(provider, 1, true);
  const free = await seed(provider, 2, true);
  const release = reserveOAuthSession(busy, "private-foreign");
  try {
    const credentials = await getProviderCredentials(provider, null, [busy, free], null, { ...options, reserveOAuthSession: true });
    if (credentials && "releaseOAuthSession" in credentials) credentials.releaseOAuthSession?.();
    expect(selected()[0]).toMatchObject({ source: "oauth-capacity", selectedPriority: 2 });
    expect(readRoutingTrace().some(e => e.reason === "oauthCapacity")).toBe(true);
  } finally { release(); }
  await getProviderCredentials(provider, null, [busy, free], null, options);
  expect(selected()[1]).toMatchObject({ source: "existing-session-affinity", account: selected()[0].account });
});

test("preflight preserves the initial selection, records its rejection and explains the next choice", async () => {
  const provider = "trace-preflight";
  const a = await seed(provider, 1, false, true);
  const b = await seed(provider, 2);
  registerQuotaFetcher(provider, async () => ({ used: 1, total: 1, percentUsed: 1 }));
  await getProviderCredentialsWithQuotaPreflight(provider, null, [a, b], null, options);
  expect(selected().map(e => e.source)).toEqual(["new-session-priority", "quota-filter"]);
  expect(readRoutingTrace().find(e => e.reason === "quotaPreflight")?.account).toBe(selected()[0].account);
  expect(selected()[1].selectedPriority).toBe(2);
});

test("deferred exclusive claims record the winner once and other callers see a lease skip", async () => {
  const provider = "anthropic";
  const a = await seed(provider, 1);
  const b = await seed(provider, 2);
  const leaseOwnerId = `vlo_${"z".repeat(43)}`;
  await getProviderCredentialsWithQuotaPreflight(provider, null, [a, b], null, {
    lease: { mode: "acquire", context: { leaseOwnerId, generation: 0 }, apiKeyId: "private-key-id" },
    materializeCredentials: false,
  });
  expect(selected()).toHaveLength(1);
  expect(selected()[0]).toMatchObject({ source: "exclusive-lease", selectedPriority: 1 });
  await getProviderCredentials(provider, null, [a, b]);
  expect(readRoutingTrace().find(e => e.reason === "leaseUnavailable")?.account).toBe(selected()[0].account);
  expect(selected()[1].selectedPriority).toBe(2);
  for (const secret of [leaseOwnerId, "private-"]) expect(JSON.stringify(readRoutingTrace())).not.toContain(secret);
});

test("trace rejects untrusted metadata even if a caller bypasses TS", () => {
  recordRoutingTrace({ kind: "selection", provider: "private-provider", account: "private-account", reason: "selected",
    source: "private-prompt", effectiveStrategy: "private-strategy", selectedPriority: "private-priority",
    pinAgeMs: -1, pinTtlMs: Infinity, sessionKey, token: "private-token" } as any);
  expect(Object.keys(selected()[0]).sort()).toEqual(["account", "kind", "provider", "reason", "time"]);
  expect(JSON.stringify(readRoutingTrace())).not.toContain("private-");
});
