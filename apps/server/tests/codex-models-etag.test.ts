import { expect, mock, setSystemTime, test } from "bun:test";
import { Hono } from "hono";

process.env.JWT_SECRET ||= "codex-catalog-fixture-secret-0123456789";
process.env.API_KEY_SECRET ||= "codex-etag-fixture-secret-0123456789";
mock.module("../src/sse/handlers/chat.ts", () => ({
  handleChat: async () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }),
}));
const { requireAuth } = await import("../server/auth");
const { createV1Api } = await import("../server/v1");
const { codexModels } = await import("../server/codexModels");
const { createApiKey, updateApiKeyPermissions, getApiKeys } = await import("../src/lib/db/apiKeys");
const { createProviderConnection, updateProviderConnection } = await import("../src/lib/db/providers");
const app = new Hono();
app.use("*", requireAuth);
app.get("/v1/codex/models", (c) => codexModels(c.req.raw));
app.route("/v1", createV1Api(async () => {}));
const headers = (key: string) => ({ authorization: `Bearer ${key}` });
const catalog = (key: string) => app.request("/v1/codex/models?client_version=0.179.0", { headers: headers(key) });
const turn = (key: string) => app.request("/v1/responses", {
  method: "POST", headers: headers(key), body: JSON.stringify({ model: "fixture", stream: true, input: "hi" }),
});

test("invalid credentials receive neither catalog nor picker hints", async () => {
  for (const request of [catalog, turn]) {
    const response = await request("invalid");
    expect(response.status).toBe(401);
    expect(response.headers.has("etag")).toBe(false);
    expect(response.headers.has("x-models-etag")).toBe(false);
  }
});

test("the Codex picker respects models endpoint permissions on both GET and HEAD", async () => {
  const key = await createApiKey("desktop", "test");
  await updateApiKeyPermissions(key.id, { allowedEndpoints: ["chat"] });
  for (const method of ["GET", "HEAD"]) {
    const response = await app.request("/v1/codex/models?client_version=0.179.0", { method, headers: headers(key.key) });
    expect(response.status).toBe(403);
    expect(response.headers.has("etag")).toBe(false);
  }
  await updateApiKeyPermissions(key.id, { allowedEndpoints: ["models"] });
  expect((await catalog(key.key)).status).toBe(200);
});

test("picker hints track the key-visible catalog and warm after invalidation", async () => {
  const full = await createApiKey("full", "test");
  const limited = await createApiKey("limited", "test");
  await updateApiKeyPermissions(limited.id, ["fixture/absent"]);
  const connection = await createProviderConnection({ provider: "openai", authType: "apikey", apiKey: "fixture", isActive: true });
  const first = await catalog(full.key);
  expect(first.status).toBe(200);
  const tag = first.headers.get("etag");
  expect(tag).toMatch(/^"[a-f0-9]{64}"$/);
  expect((await catalog(full.key)).headers.get("etag")).toBe(tag);
  const stream = await turn(full.key);
  expect(stream.headers.get("x-models-etag")).toBe(tag);
  expect(await stream.text()).toBe("data: [DONE]\n\n");
  const restricted = (await catalog(limited.key)).headers.get("etag");
  expect(restricted).toBeTruthy();
  expect(restricted).not.toBe(tag);
  expect((await turn(limited.key)).headers.get("x-models-etag")).toBe(restricted);
  await updateApiKeyPermissions(limited.id, { modelAccessMode: "all", allowedModels: [] });
  expect((await catalog(limited.key)).headers.get("etag")).toBe(tag);
  expect((await catalog(full.key)).headers.get("etag")).toBe(tag);
  await updateProviderConnection(connection.id, { isActive: false });
  // The last tag is served until the interval passes, then the new catalog's tag replaces it.
  expect((await turn(full.key)).headers.get("x-models-etag")).toBe(tag);
  setSystemTime(Date.now() + 31_000);
  let warmed = tag;
  for (let i = 0; i < 100 && warmed === tag; i++) {
    await Bun.sleep(20);
    warmed = (await turn(full.key)).headers.get("x-models-etag");
  }
  setSystemTime();
  expect(warmed).toBeTruthy();
  expect(warmed).not.toBe(tag);
  expect((await catalog(full.key)).headers.get("etag")).toBe(warmed);
});

// Account selection writes to the connection on every request, which advances the catalog revision.
test("picker hints survive the account bookkeeping that every real request writes", async () => {
  const key = (await createApiKey("traffic", "test")).key;
  const connection = await createProviderConnection({ provider: "openai", authType: "apikey", apiKey: "traffic", name: "traffic", isActive: true });
  const use = (n: number) => updateProviderConnection(connection.id, { lastUsedAt: new Date(1_800_000_000_000 + n).toISOString(), consecutiveUseCount: n });
  const tag = (await catalog(key)).headers.get("etag");
  for (let n = 1; n <= 3; n++) {
    await use(n);
    expect((await turn(key)).headers.get("x-models-etag")).toBe(tag);
  }
});

test("a catalog change still reaches the hint while bookkeeping writes continue", async () => {
  const key = (await createApiKey("busy", "test")).key;
  const connection = await createProviderConnection({ provider: "openai", authType: "apikey", apiKey: "busy", name: "busy", isActive: true });
  const before = (await catalog(key)).headers.get("etag");
  await updateApiKeyPermissions((await getApiKeys()).find((k) => k.name === "busy")!.id, ["fixture/absent"]);
  let hint: string | null = null;
  setSystemTime(Date.now() + 31_000);
  for (let n = 0; n < 100 && (!hint || hint === before); n++) {
    await updateProviderConnection(connection.id, { consecutiveUseCount: n + 1 });
    hint = (await turn(key)).headers.get("x-models-etag");
    await Bun.sleep(20);
  }
  setSystemTime();
  expect(hint).toBeTruthy();
  expect(hint).not.toBe(before);
  expect((await catalog(key)).headers.get("etag")).toBe(hint);
});
