import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { SignJWT } from "jose";
import { gatewayChatModels } from "../server/gatewayCatalog";
import { desktopModelEntry, restoreDesktopModel } from "../src/shared/utils/desktopRoutes";
import { createApiKey, updateApiKeyPermissions } from "../src/lib/db/apiKeys";
import { createProviderConnection } from "../src/lib/db/providers";
import { createCombo } from "../src/lib/db/combos";
import { replaceSyncedAvailableModelsForConnection } from "../src/lib/db/models";
import server from "../server/styx";

const client = { "X-Styx-Client": "antigravity-desktop" };
const cli = { "X-Styx-Client": "antigravity-cli" };
const claude = { "X-Styx-Client": "claude-desktop" };
const get = (headers: Record<string, string>, query = "", method = "GET") =>
  server.fetch(new Request(`http://localhost/v1/models${query}`, { headers, method }));

test("desktop projection keeps exact IDs, never imports specialty models or arbitrary fields", () => {
  const entry = { id: "gateway/Org/Model-X", type: "chat", owned_by: "gateway", extra: "omit" };
  const rows = gatewayChatModels([entry, entry, { id: "Combo" }, { id: "combo" }, { id: "native", supported_endpoints: ["responses"] },
    { id: "vision", type: "image" }, { id: "vector", type: "embedding" }, { id: " " },
    { id: "specialty", supported_endpoints: ["audio-speech"] }]);
  expect(rows.map(row => row.id)).toEqual([entry.id, "Combo", "combo", "native"]);
  expect(rows[0]).not.toHaveProperty("extra");
});

test("gateway pickers require a client key even with an admin cookie and honor models endpoint permissions", async () => {
  const token = await new SignJWT({ authenticated: true }).setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h").sign(new TextEncoder().encode(process.env.JWT_SECRET));
  const cookie = `auth_token=${token}`;
  expect((await get({ cookie })).status).toBe(200);
  expect((await get({ cookie, ...client })).status).toBe(401);
  expect((await get({ cookie, ...cli })).status).toBe(401);
  expect((await get({ cookie, ...claude })).status).toBe(401);
  expect((await get({ ...client, authorization: "Bearer bogus" })).status).toBe(401);
  const key = await createApiKey("chat only", "fixture");
  expect((await get({ ...client, "x-api-key": key.key, cookie })).status).toBe(401);
  await updateApiKeyPermissions(key.id, { allowedEndpoints: ["chat"] });
  for (const method of ["GET", "HEAD"]) {
    expect((await get({ ...client, authorization: `Bearer ${key.key}` }, "", method)).status).toBe(403);
    expect((await get({ ...cli, authorization: `Bearer ${key.key}` }, "", method)).status).toBe(403);
    expect((await get({ ...claude, authorization: `Bearer ${key.key}` }, "", method)).status).toBe(403);
  }
});

test("compact discovery and ordinary clients share no projected response across keys or permission changes", async () => {
  const account = await createProviderConnection({ provider: "inferway", authType: "apikey", name: "AGY", apiKey: "fixture-only" });
  const a = "vendor/Org/claude-sonnet-4-6", b = "vendor/Other";
  await replaceSyncedAvailableModelsForConnection("inferway", String(account.id), [a, b].map(id => ({ id, name: id })));
  const first = await createApiKey("A", "fixture"), second = await createApiKey("B", "fixture");
  const allow = (keyId: string, name: string) => updateApiKeyPermissions(keyId, { modelAccessMode: "restricted", allowedModels: [`inferway/${name}`] });
  await allow(first.id, a);
  await allow(second.id, b);
  const list = async (key: string, expected: string) => {
    const headers = { authorization: `Bearer ${key}` };
    const response = await get({ ...headers, ...client }, "?configuredOnly=false&prefix=alias");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toContain("X-Styx-Client");
    const result = await response.json();
    expect(result.object).toBe("list");
    expect(result.data.map(row => row.id)).toEqual([`inferway/${expected}`]);
    const terminal = await get({ ...headers, ...cli });
    expect(terminal.headers.get("cache-control")).toContain("no-store");
    expect((await terminal.json()).data.map(row => row.id)).toEqual([`inferway/${expected}`]);
    const desktop = await get({ ...headers, ...claude }, "?configuredOnly=false&prefix=dual");
    expect(desktop.headers.get("cache-control")).toContain("no-store");
    expect(desktop.headers.get("vary")).toContain("X-Styx-Client");
    const id = `inferway/${expected}`;
    const { data } = await desktop.json();
    expect(data).toEqual([
      { id: desktopModelEntry(id).name, type: "model", display_name: expected === a ? expect.any(String) : id },
    ]);
    const body = { model: data[0].id };
    expect(restoreDesktopModel(new Request("http://localhost/v1/messages", { headers: claude }), body)).toBe(true);
    expect(body.model).toBe(id);
    expect(JSON.stringify(result)).not.toContain(key);
    const original = await (await get(headers, "?configuredOnly=true&prefix=canonical&effort=compact")).json();
    expect(original.data.find(row => row.id === `inferway/${expected}`)?.type).toBe("chat");
  };
  await list(first.key, a);
  await list(second.key, b);
  await allow(first.id, b);
  await list(first.key, b);
}, 20_000);

test("desktop hides denied public IDs and combos, even when their underlying models are permitted", async () => {
  const account = await createProviderConnection({ provider: "inferhub", authType: "apikey", name: "private", apiKey: "fixture-only" });
  await replaceSyncedAvailableModelsForConnection("inferhub", String(account.id), ["Hidden", "Visible"].map(id => ({ id, name: id })));
  for (const name of ["Team", "Private"]) {
    await createCombo({ name, strategy: "priority", models: ["inferhub/Visible"], isActive: true });
  }
  const key = await createApiKey("Limited", "fixture");
  await updateApiKeyPermissions(key.id, { blockedModels: ["inferhub/Hidden"], allowedCombos: ["combo/Team"] });
  const response = await get({ ...client, authorization: `Bearer ${key.key}` });
  expect(response.status).toBe(200);
  const ids = (await response.json()).data.map(row => row.id);
  expect(ids).toContain("Team");
  expect(ids).toContain("inferhub/Visible");
  expect(ids).not.toContain("Private");
  expect(ids).not.toContain("inferhub/Hidden");
  const forClaude = await get({ ...claude, authorization: `Bearer ${key.key}` });
  const entries = (await forClaude.json()).data;
  expect(entries.map(row => row.id)).toEqual(ids.map(id => desktopModelEntry(id).name));
  expect(entries.find(row => row.display_name === "Team")?.id).toStartWith("styx-claude-desktop-");
  expect(entries.map(row => row.display_name)).not.toContain("Private");
}, 20_000);
