import "./helpers/test-secrets";
import "./helpers/require-isolated-runner";
import { expect, test, spyOn } from "bun:test";
import { BaseExecutor } from "../open-sse/executors/base";
import { POST } from "../src/app/api/v1/messages/count_tokens/route";
import { createApiKey, updateApiKeyPermissions } from "../src/lib/db/apiKeys";
import { setCcAliasProviderSetting } from "../src/lib/db/ccDiscoveryAliases";
import { createCombo } from "../src/lib/db/combos";
import { createProviderConnection } from "../src/lib/db/providers";
import { desktopModelEntry } from "../src/shared/utils/desktopRoutes";

test("Desktop counts use the mirror target for policy and executor selection, and stay local for combos", async () => {
  for (const provider of ["openai", "claude"]) {
    await createProviderConnection({ provider, name: "Count fixture", authType: "apikey", apiKey: "fixture-only", isActive: true });
  }
  setCcAliasProviderSetting("openai", "on");
  const model = "openai/gpt-4";
  const key = await createApiKey("Desktop counts", "fixture");
  const denied = await createApiKey("Desktop denied", "fixture");
  await updateApiKeyPermissions(denied.id, { blockedModels: [model] });
  await createCombo({ name: "Team [1m]", strategy: "priority", models: [model], isActive: true });
  const calls: string[] = [];
  const count = spyOn(BaseExecutor.prototype, "countTokens").mockImplementation(async function (this: BaseExecutor, input) {
    calls.push(`${this.provider}/${input.model}`);
    return { input_tokens: 7, source: "provider", provider: this.provider };
  });
  const post = (id: string, bearer: string) => POST(new Request("http://localhost/v1/messages/count_tokens", {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "x-styx-client": "claude-desktop", "content-type": "application/json" },
    body: JSON.stringify({ model: desktopModelEntry(id).name, messages: [{ role: "user", content: "fixture" }] }),
  }));
  try {
    const mirror = `claude/${model}`;
    expect((await post(mirror, denied.key)).status).toBe(403);
    expect(await (await post("Team [1m]", key.key)).json()).toMatchObject({ source: "local" });
    expect(calls).toEqual([]);
    expect(await (await post(mirror, key.key)).json()).toMatchObject({ provider: "openai", model: "gpt-4" });
    expect(calls).toEqual([model]);
  } finally {
    count.mockRestore();
  }
}, 15_000);
