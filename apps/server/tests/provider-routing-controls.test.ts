import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { createAdminApi } from "../server/admin";
import { simulateRoutingDryRun } from "../server/routingDryRun";
import { getDbInstance } from "../src/lib/db/core";
import { createProviderConnection, createProviderNode, deleteProviderNode, getProviderConnections, updateProviderConnection } from "../src/lib/db/providers";
import { getSettings, getSettingsRevision, getSettingsSnapshot, updateSettings } from "../src/lib/db/settings";
import { getProviderCredentials } from "../src/sse/services/auth";
import { clearRoutingTrace, readRoutingTrace } from "../src/sse/services/routingDecisionTrace";
import { accountRoutingView } from "../src/domain/accountRouting";
import { createCombo } from "../src/lib/db/combos";
import { getSessionAccountAffinity } from "../src/lib/db/sessionAccountAffinity";
import { reserveOAuthSession } from "../open-sse/services/oauthSessionOccupancy";
import { acquireExclusiveConnectionLease } from "../src/lib/db/exclusiveConnectionLeases";

const app = createAdminApi();
const send = (method: string, path: string, data: unknown) => app.request(path, {
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});
const rank = (id: string, priority: number, expectedOrder: string[]) =>
  send("PATCH", `/connections/${id}`, { priority, expectedOrder });
const strategy = (id: string, override: unknown, expectedRevision: number) =>
  send("PUT", `/providers/${id}/strategy`, { override, expectedRevision });
const seed = async (provider: string, name: string, isActive = true, authType = "apikey") => {
  const row = await createProviderConnection({ provider, name, isActive, authType,
    ...(authType === "apikey" ? { apiKey: `fixture-only-${name}` } : { accessToken: `fixture-only-${name}` }) });
  return row!.id as string;
};
const ranks = async (provider: string) => (await getProviderConnections({ provider })).map(c => [c.id, c.priority]);

test("an account move is provider-wide, atomic, replay-safe and independent of strategy", async () => {
  const provider = "glm";
  const a = await seed(provider, "Z");
  const b = await seed(provider, "Y", false, "oauth");
  const c = await seed(provider, "A");
  const other = await seed("anthropic", "separate");
  await updateSettings({ fallbackStrategy: "priority", providerStrategies: { glm: { fallbackStrategy: "round-robin" } } });
  const db = getDbInstance();
  const metadata = () => db.prepare("SELECT id, is_active, updated_at, last_used_at, api_key, access_token FROM provider_connections ORDER BY id").all();
  const previous = metadata();
  const revision = await getSettingsRevision();
  const initial = [a, b, c];
  expect((await rank(a, 0, initial)).status).toBe(400);
  expect((await rank(a, 4, initial)).status).toBe(400);
  expect(await ranks(provider)).toEqual([[a, 1], [b, 2], [c, 3]]);
  expect(await (await rank(a, 2, initial)).json()).toEqual({ success: true, changed: true });
  expect(await (await rank(a, 2, initial)).json()).toEqual({ success: true, changed: false });
  expect((await rank(c, 1, initial)).status).toBe(409);
  expect((await rank(c, 1, [a, other, c])).status).toBe(409);
  expect(await ranks(provider)).toEqual([[b, 1], [a, 2], [c, 3]]);
  expect(await ranks("anthropic")).toEqual([[other, 1]]);
  expect(db.prepare("SELECT count(*) n FROM audit_log WHERE action='connection.priority'").get()).toEqual({ n: 1 });
  expect((await rank(c, 1, [b, a, c])).status).toBe(200);
  expect(await ranks(provider)).toEqual([[c, 1], [b, 2], [a, 3]]);
  expect(metadata()).toEqual(previous);
  expect(await getSettingsRevision()).toBe(revision);
  expect((await getSettings()).providerStrategies).toEqual({ glm: { fallbackStrategy: "round-robin" } });
  // A storage error partway through a move must not leave duplicate priorities.
  db.exec("CREATE TRIGGER fail_rank BEFORE UPDATE OF priority ON provider_connections WHEN NEW.priority = 2 BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END");
  try {
    expect((await rank(a, 1, [c, b, a])).status).toBe(500);
  } finally { db.exec("DROP TRIGGER fail_rank"); }
  expect(await ranks(provider)).toEqual([[c, 1], [b, 2], [a, 3]]);
});

test("inherit removes both provider options, rejects conflicts and cleans up only a deleted node", async () => {
  const node = await createProviderNode({ type: "openai-compatible", name: "Example", prefix: "test-routing", apiType: "chat", baseUrl: "https://example.invalid/v1" });
  const id = String(node.id);
  await updateSettings({ fallbackStrategy: "priority", providerStrategies: { claude: { fallbackStrategy: "least-used" } } });
  const before = await getSettingsRevision();
  const local = { fallbackStrategy: "round-robin", stickyRoundRobinLimit: 5 };
  expect((await strategy("codex", { fallbackStrategy: "unknown" }, before)).status).toBe(400);
  expect((await strategy("codex", { stickyRoundRobinLimit: 0 }, before)).status).toBe(400);
  expect((await strategy("codex", { unrelated: true }, before)).status).toBe(400);
  expect((await strategy("codex", local, before)).status).toBe(200);
  expect(await (await strategy("codex", local, before)).json()).toEqual({ success: true, changed: false });
  expect(await getSettingsRevision()).toBe(before + 1);
  expect((await strategy(id, local, before)).status).toBe(409);
  expect((await strategy(id, local, before + 1)).status).toBe(200);
  expect((await strategy("codex", null, before + 2)).status).toBe(200);
  expect(await (await strategy("codex", null, before + 2)).json()).toEqual({ success: true, changed: false });
  expect(accountRoutingView(getSettingsSnapshot())).toMatchObject({ strategy: "priority", revision: before + 3 });
  expect((await getSettings()).providerStrategies).toEqual({ [id]: local, claude: { fallbackStrategy: "least-used" } });
  await deleteProviderNode(id);
  expect((await getSettings()).providerStrategies).toEqual({ claude: { fallbackStrategy: "least-used" } });
  expect(await getSettingsRevision()).toBe(before + 4);
  expect((await strategy(id, local, before + 3)).status).toBe(404);
  expect((await send("PATCH", "/settings", { expectedRevision: before + 3, providerStrategies: { [id]: local } })).status).toBe(409);
});

test("strategy changes roll back with audit failures and preserve unrelated stored metadata", async () => {
  const other = { fallbackStrategy: "least-used", legacy: "keep" };
  await updateSettings({ providerStrategies: { claude: other } });
  const revision = await getSettingsRevision();
  const db = getDbInstance();
  db.exec("CREATE TRIGGER reject_strategy BEFORE INSERT ON audit_log WHEN NEW.action='provider.strategy' BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END");
  try {
    expect((await strategy("openai", { fallbackStrategy: "priority" }, revision)).status).toBe(500);
  } finally { db.exec("DROP TRIGGER reject_strategy"); }
  expect(await getSettingsRevision()).toBe(revision);
  expect((await getSettings()).providerStrategies).toEqual({ claude: other });
  const [one, two] = await Promise.all(["openai", "codex"].map(id => strategy(id, { fallbackStrategy: "priority" }, revision)));
  expect([one.status, two.status].sort()).toEqual([200, 409]);
  expect(await getSettingsRevision()).toBe(revision + 1);
  expect((await getSettings()).providerStrategies).toMatchObject({ claude: other });
  expect(accountRoutingView(getSettingsSnapshot()).overrides.claude).toEqual({ fallbackStrategy: "least-used" });
});

test("priority wins for new sessions, preserves pins, and still fails over", async () => {
  await updateSettings({ fallbackStrategy: "priority", providerStrategies: {}, sessionAffinityTtlMs: 1800000 });
  const first = await seed("openai", "primary");
  const second = await seed("openai", "standby");
  const select = async (sessionKey: string) => {
    const result = await getProviderCredentials("openai", null, [first, second], "fixture", { sessionKey });
    return result && "connectionId" in result ? result.connectionId : null;
  };
  await updateProviderConnection(first, { lastUsedAt: new Date().toISOString() });
  expect(await select("old")).toBe(first);
  expect((await rank(second, 1, [first, second])).status).toBe(200);
  expect(await select("old")).toBe(first);
  expect(await select("new")).toBe(second);
  await updateProviderConnection(second, { rateLimitedUntil: new Date(Date.now() + 60_000).toISOString() });
  expect(await select("new")).toBe(first);
  expect(readRoutingTrace().some(event => event.reason === "rateLimited")).toBe(true);
});

test("dry runs use effective account policy without advancing rotation, writing pins or trace events", async () => {
  const a = await seed("codex", "recent", true, "oauth");
  const b = await seed("codex", "old", true, "oauth");
  await updateProviderConnection(a, { lastUsedAt: "2026-02-01T00:00:00Z", consecutiveUseCount: 2 });
  await updateProviderConnection(b, { lastUsedAt: "2026-01-01T00:00:00Z" });
  const db = getDbInstance();
  const selectionState = () => db.prepare("SELECT id, last_used_at, consecutive_use_count FROM provider_connections WHERE provider='codex' ORDER BY id").all();
  const original = selectionState();
  clearRoutingTrace();
  const preview = () => simulateRoutingDryRun({ target: "codex/gpt-6.3-astra" });
  const configure = (fallbackStrategy: string, stickyRoundRobinLimit = 1) => updateSettings({
    fallbackStrategy: "priority", providerStrategies: { codex: { fallbackStrategy, stickyRoundRobinLimit } },
  });
  await configure("least-used");
  expect((await preview()).winner?.accountId).toBe(b);
  await configure("round-robin", 3);
  expect((await preview()).steps[0]).toMatchObject({ accountStrategy: "round-robin", overridden: true, selectedAccountId: a });
  await configure("round-robin", 2);
  expect((await preview()).winner?.accountId).toBe(b);
  await configure("strict-random");
  const dynamic = await preview();
  expect(dynamic.steps[0].eligibleCount).toBe(2);
  expect(dynamic.winner).toBeNull();
  expect(selectionState()).toEqual(original);
  expect(readRoutingTrace()).toEqual([]);
  expect(db.prepare("SELECT count(*) n FROM key_value WHERE namespace='session_account_affinity' AND key LIKE 'codex:%'").get()).toEqual({ n: 0 });
});

test("a custom prefix uses the saved node strategy for new sessions; fallback skips sticky rotation", async () => {
  const prefix = "rotation-fixture";
  const node = await createProviderNode({ type: "openai-compatible", name: "Rotation", prefix, apiType: "chat", baseUrl: "https://rotation.invalid/v1" });
  const provider = String(node.id);
  const a = await seed(provider, "first");
  const b = await seed(provider, "second");
  const c = await seed(provider, "third");
  await updateSettings({ fallbackStrategy: "priority", stickyRoundRobinLimit: 10, providerStrategies: {} });
  expect((await strategy(provider, { fallbackStrategy: "round-robin", stickyRoundRobinLimit: 2 }, await getSettingsRevision())).status).toBe(200);
  const select = async (sessionKey: string, exclude: string | null = null) => {
    const result = await getProviderCredentials(prefix, exclude, null, "fixture", { sessionKey });
    return result && "connectionId" in result ? result.connectionId : null;
  };
  const preview = () => simulateRoutingDryRun({ target: `${prefix}/fixture` });
  expect(await select("one")).toBe(a);
  expect((await preview()).winner?.accountId).toBe(a);
  expect(await select("two")).toBe(a);
  expect((await preview()).winner?.accountId).toBe(b);
  expect(await select("three")).toBe(b);
  // Ensure distinct timestamps on fast CI runners without relying on a timer.
  await updateProviderConnection(a, { lastUsedAt: "2025-01-01T00:00:00Z" });
  expect((await preview()).winner?.accountId).toBe(b);
  expect(await select("retry", a)).toBe(c);
  expect(await select("one")).toBe(a);
  expect((await strategy(provider, null, await getSettingsRevision())).status).toBe(200);
  expect((await preview()).steps[0]).toMatchObject({ accountStrategy: "priority", overridden: false, selectedAccountId: a });
  expect(await select("four")).toBe(a);
  expect(await select("three")).toBe(b);
});

test("OAuth capacity is resolved before pinning, and usage follows the selected peer", async () => {
  const provider = "qoder";
  await updateSettings({ fallbackStrategy: "priority", providerStrategies: {} });
  const first = await seed(provider, "busy", true, "oauth");
  const second = await seed(provider, "free", true, "oauth");
  const sessionKey = "capacity-test";
  const select = async () => {
    const result = await getProviderCredentials(provider, null, null, "fixture", { sessionKey, reserveOAuthSession: true });
    if (result && "releaseOAuthSession" in result) result.releaseOAuthSession?.();
    return result && "connectionId" in result ? result.connectionId : null;
  };
  const release = reserveOAuthSession(first, "other");
  try { expect(await select()).toBe(second); } finally { release(); }
  expect(getSessionAccountAffinity(sessionKey, provider, 1800000)?.connectionId).toBe(second);
  expect(getDbInstance().prepare("SELECT last_used_at FROM provider_connections WHERE id=?").get(first)).toEqual({ last_used_at: null });
  expect(await select()).toBe(second);
});

test("dry run respects account pins, allowlists, epoch cooldowns, leases and unresolved steps", async () => {
  const provider = "mistral";
  const a = await seed(provider, "one");
  const b = await seed(provider, "two");
  const model = `${provider}/fixture`;
  await updateSettings({ fallbackStrategy: "priority", providerStrategies: {} });
  await createCombo({ name: "filtered-fixture", strategy: "priority", models: [{ model, connectionId: b }, { model, allowedConnectionIds: [a] }] });
  const preview = () => simulateRoutingDryRun({ target: "filtered-fixture" });
  expect((await preview()).steps.map(s => s.selectedAccountId)).toEqual([b, a]);
  await updateProviderConnection(b, { rateLimitedUntil: String(Date.now() + 60000) });
  expect((await preview()).winner?.accountId).toBe(a);
  await createCombo({ name: "nested-fixture", strategy: "priority", models: [{ kind: "combo-ref", comboName: "filtered-fixture" }, model] });
  const nested = await simulateRoutingDryRun({ target: "nested-fixture" });
  expect(nested.steps[0].requiresLiveRouting).toBe(true);
  expect(nested.winner).toBeNull();
  const lease = acquireExclusiveConnectionLease({ leaseOwnerId: `vlo_${"a".repeat(43)}`, apiKeyId: "fixture", provider, connectionId: a });
  expect(lease.kind).toBe("ACQUIRED");
  expect((await preview()).winner).toBeNull();
  expect((await preview()).steps[1].candidates[0].reason).toContain("exclusive lease");
});
