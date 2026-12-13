import { afterEach, expect, test } from "bun:test";
import { getDbInstance } from "../src/lib/db/core";
import { createProviderConnection } from "../src/lib/db/providers";
import { createProviderNode } from "../src/lib/db/providers/nodes";
import { updateSettings } from "../src/lib/db/settings";
import { VisionBridgeGuardrail } from "../src/lib/guardrails/visionBridge";
import { hasUsableCredentialsForModel as checkCreds } from "../src/lib/guardrails/visionBridgeCredentials";
import {
  clearSelectionCache,
  getBestVisionModel,
  getFallbackModels,
} from "../src/lib/guardrails/visionBridgeRouter";
import { getModelInfo } from "../src/sse/services/model";

async function connectNode(id: string, prefix: string, type: string) {
  await createProviderNode({ id, name: prefix, prefix, type, apiType: "chat" });
  await createProviderConnection({
    provider: id,
    authType: "apikey",
    apiKey: "fixture-key",
    isActive: true,
  });
}

afterEach(async () => {
  clearSelectionCache();
  await updateSettings({ blockedProviders: [] });
});

test.each([
  ["openai-compatible", "fixture-gateway"],
  ["anthropic-compatible", "fixture-lantern"],
])("Vision Bridge preserves image-history requests to a connected %s node", async (type, prefix) => {
  const id = `${type}-fixture-node`;
  await connectNode(id, prefix, type);
  let described = 0;
  const bridge = new VisionBridgeGuardrail({ deps: {
    callVisionModel: async () => { described++; return "fixture caption"; },
    getSettings: async () => ({
      modalityBridgeVisionEnabled: true,
      modalityBridgeVisionMode: "auto",
      modalityBridgeCacheEnabled: false,
    }),
  } });
  for (const target of [prefix, id]) {
    const model = `${target}/fixture/text-model`;
    expect(await getModelInfo(model)).toMatchObject({
      provider: id,
      model: "fixture/text-model",
      compatibleNodeType: type,
    });
    expect(await checkCreds(model)).toBe(true);

    const followUp = { role: "user", content: "Text follow-up" };
    expect(await bridge.preCall({ model, messages: [followUp] }, { model })).toEqual({ block: false });
    const result = await bridge.preCall({ model, messages: [
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,c2FmZQ==" } }] },
      followUp,
    ] }, { model });
    expect(result.block).toBe(false);
    expect(result.modifiedPayload).toMatchObject({ model });
    expect(JSON.stringify(result.modifiedPayload)).toContain("fixture caption");
  }
  expect(described).toBe(2);

  await updateSettings({ blockedProviders: [id] });
  expect(await checkCreds(`${prefix}/fixture/text-model`)).toBe(false);
  await updateSettings({ blockedProviders: [prefix] });
  expect(await checkCreds(`${id}/fixture/text-model`)).toBe(false);
});

test("a blocked ZCode is ineligible as an auto, cached, fixed, or fallback model", async () => {
  const zcode = "zc/glm-5.3-flash";
  const deps = { hasUsableCredentials: (candidate: string) =>
    candidate === zcode ? checkCreds(candidate) : Promise.resolve(false) };
  expect(await getBestVisionModel({}, deps)).toBe(zcode);

  for (const blocked of ["zc", "zcode"]) {
    await updateSettings({ blockedProviders: [blocked] });
    expect(await checkCreds(zcode)).toBe(false);
    expect(await checkCreds("zcode/glm-5.3-flash")).toBe(false);
    expect(await getBestVisionModel({}, deps)).toBeNull();
    expect(await getBestVisionModel({ fixedModel: zcode }, deps)).toBeNull();
    expect(await getFallbackModels("another/model", {}, deps)).not.toContain(zcode);
  }
});

test("legacy custom prefix collisions preserve dispatch eligibility semantics", async () => {
  const first = "fixture-exact-node-id";
  const second = "fixture-second-node-id";
  const prefix = "fixture-duplicate";
  await connectNode(first, prefix, "openai-compatible");
  await connectNode(second, "fixture-distinct", "anthropic-compatible");
  const setPrefix = getDbInstance().prepare("UPDATE provider_nodes SET prefix = ? WHERE id = ?");
  setPrefix.run(prefix, second);

  const target = (name: string) => `${name}/fixture-model`;
  expect(await getModelInfo(target(prefix))).toMatchObject({
    provider: null,
    errorType: "model_not_found",
  });
  expect(await checkCreds(target(prefix))).toBe(false);
  for (const id of [first, second]) {
    expect((await getModelInfo(target(id))).provider).toBe(id);
    expect(await checkCreds(target(id))).toBe(true);
  }

  // An exact node ID takes priority over another node's matching prefix.
  setPrefix.run(first, second);
  expect((await getModelInfo(target(first))).provider).toBe(first);
  await updateSettings({ blockedProviders: [second] });
  expect(await checkCreds(target(first))).toBe(true);

  // A legacy compatible prefix cannot shadow a built-in alias.
  setPrefix.run("cx", second);
  await updateSettings({ blockedProviders: [] });
  expect((await getModelInfo(target("cx"))).provider).toBe("codex");
  expect(await checkCreds(target("cx"))).toBe(false);
  expect((await getModelInfo(target(second))).provider).toBe(second);
  await updateSettings({ blockedProviders: ["cx"] });
  expect(await checkCreds(target(second))).toBe(true);
});
