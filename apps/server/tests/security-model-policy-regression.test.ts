import { expect, test } from "bun:test";
import { Hono } from "hono";

process.env.API_KEY_SECRET = "synthetic-security-model-policy-test-secret";
const { createApiKey, updateApiKeyPermissions } = await import("../src/lib/db/apiKeys.ts");
const { requireAuth } = await import("../server/auth.ts");
const { enforceApiKeyPolicy } = await import("../src/shared/utils/apiKeyPolicy.ts");

test("model denials apply to direct and routed targets without an allow-list", async () => {
  const { validateApiKeyRoutingTarget } = await import("../src/shared/utils/apiKeyPolicy.ts");
  const { createKeyGroup, addKeyToGroup, addGroupPermission } = await import("../src/lib/db/apiKeyGroups.ts");
  const key = await createApiKey("model policy", "fixture");
  const request = new Request("http://localhost/v1/chat/completions", { headers: { authorization: `Bearer ${key.key}` } });
  const check = async () => {
    const ok = await enforceApiKeyPolicy(request, "inferway/visible");
    expect(ok.rejection).toBeNull();
    expect((await enforceApiKeyPolicy(request, "inferway/hidden")).rejection?.status).toBe(403);
    expect((await validateApiKeyRoutingTarget(request, key.key, ok.apiKeyInfo, "inferway/hidden"))?.status).toBe(403);
  };
  await updateApiKeyPermissions(key.id, { blockedModels: ["inferway/hidden"] });
  await check();
  await updateApiKeyPermissions(key.id, { blockedModels: [] });
  const group = createKeyGroup("Model scope");
  addGroupPermission(group.id, "*", "allow");
  addGroupPermission(group.id, "hidden", "deny", "inferway");
  expect(addKeyToGroup(key.id, group.id)).toBe(true);
  await check();
});

test("models endpoint enforces an API key's endpoint restriction", async () => {
  const key = await createApiKey("models-policy", "test-machine");
  await updateApiKeyPermissions(key.id, { allowedEndpoints: ["chat"] });
  const app = new Hono();
  app.use("*", requireAuth);
  app.get("/v1/models", c => c.json({ data: [] }));
  const response = await app.request("/v1/models", { headers: { authorization: `Bearer ${key.key}` } });
  expect(response.status).toBe(403);
});

test("invalid schedule timezone denies rather than bypassing access hours", async () => {
  const key = await createApiKey("invalid-schedule", "test-machine");
  await updateApiKeyPermissions(key.id, { accessSchedule: { enabled: true, from: "09:00", until: "17:00", days: [0,1,2,3,4,5,6], tz: "Invalid/Timezone" } });
  const request = new Request("http://localhost/v1/chat/completions", { headers: { authorization: `Bearer ${key.key}` } });
  const result = await enforceApiKeyPolicy(request, null);
  expect(result.rejection?.status).toBe(403);
});
