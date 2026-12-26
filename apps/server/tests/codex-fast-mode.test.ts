import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { createAdminApi } from "../server/admin";
import { applyPortableConfigBundle } from "../server/configBundle";
import { createApiKey } from "../src/lib/db/apiKeys";
import { getSettings, updateSettings } from "../src/lib/db/settings";
import { getDbInstance } from "../src/lib/db/core";
import { createProviderConnection } from "../src/lib/db/providers";
import { replaceSyncedAvailableModelsForConnection } from "../src/lib/db/models";
import {
  applyCodexGlobalFastServiceTier,
  resolveCodexGlobalFastServiceTier,
} from "../src/lib/providers/codexFastTier";
import { calculateCost, getCodexFastCostMultiplier } from "../src/lib/usage/costCalculator";
import { updateSettingsSchema } from "../src/shared/validation/settingsSchemas";
import { initTranslators } from "../open-sse/translator/index";
import { handleChat } from "../src/sse/handlers/chat";
import { clearRoutingTrace, readRoutingTrace } from "../src/sse/services/routingDecisionTrace";

const applied = (model: string, codexServiceTier: unknown, body: Record<string, unknown> = {}) => {
  applyCodexGlobalFastServiceTier("codex", {}, { codexServiceTier }, { model, body });
  return body.service_tier;
};

test("global mode applies only when enabled and the exact model is eligible", () => {
  expect(applied("gpt-6-sol", undefined)).toBeUndefined();
  expect(applied("gpt-6-sol", { enabled: false, tier: "priority" })).toBeUndefined();
  const fast = { enabled: true, tier: "fast" };
  for (const model of ["codex/gpt-6-sol", "gpt-6.3-astra-persistent", "gpt-6.1-terra(ultra)", "gpt-5.5-high", "gpt-5.4-2026-03-05"]) {
    expect([model, applied(model, fast)]).toEqual([model, "priority"]);
  }
  for (const model of ["gpt-5.5-pro", "gpt-5.4-pro-high", "gpt-5.4-mini", "gpt-6-sol-pro"]) {
    expect([model, applied(model, fast)]).toEqual([model, undefined]);
  }
  const flex = { enabled: true, tier: "flex" };
  for (const model of ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"]) expect(applied(model, flex)).toBeUndefined();
  for (const model of ["gpt-6.1-sol", "gpt-6-luna", "gpt-5.4"]) expect(applied(model, flex)).toBe("flex");
  expect(applied("gpt-6.2-sol", { ...flex, supportedModels: ["gpt-6.2-sol"] })).toBe("flex");
});

test("the v0.5.10 two-model default expands to the complete Fast model list", () => {
  const legacy = { enabled: true, tier: "priority", supportedModels: ["gpt-5.5", "gpt-5.4"] };
  for (const model of ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-5.6-sol", "gpt-5.5", "gpt-5.4"]) {
    expect(applied(model, legacy)).toBe("priority");
  }
  expect(applied("gpt-5.5-pro", legacy)).toBeUndefined();
});

test("an explicit client tier is never replaced by the global mode", () => {
  for (const tier of ["ultrafast", "auto", "default", "flex"]) {
    expect(applied("gpt-6-sol", { enabled: true, tier: "priority" }, { service_tier: tier })).toBe(tier);
    expect(applied("gpt-6-sol", { enabled: true, tier: "default" }, { service_tier: tier })).toBe(tier);
  }
});

test("fast saved through the settings API or a config bundle is stored as priority", async () => {
  const stored = async () => ((await getSettings()).codexServiceTier as { tier?: string }).tier;
  const response = await createAdminApi().request("/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ codexServiceTier: { enabled: true, tier: "fast" } }),
  });
  expect(response.status).toBe(200);
  expect(await stored()).toBe("priority");

  await updateSettings({ codexServiceTier: { enabled: false, tier: "default" } });
  await applyPortableConfigBundle(
    { version: 1, exportedAt: new Date().toISOString(), settings: { codexServiceTier: { enabled: true, tier: "fast" } }, combos: [], providerNodes: [] },
    "merge",
  );
  expect(await stored()).toBe("priority");
  await updateSettings({ codexServiceTier: { enabled: false } });
});

test("the fast setting is canonicalized to priority", () => {
  const parsed = updateSettingsSchema.parse({ codexServiceTier: { enabled: true, tier: "fast" } });
  expect(parsed.codexServiceTier?.tier).toBe("priority");
  expect(resolveCodexGlobalFastServiceTier({ codexServiceTier: { enabled: true, tier: "FAST" } }).tier).toBe("priority");
});

test("Fast and Flex cost multipliers", async () => {
  const cost = (model: string, tier = "priority") => getCodexFastCostMultiplier("codex", model, tier);
  for (const model of ["gpt-6.3-astra-persistent", "gpt-6-luna", "codex/gpt-5.6-sol-high", "gpt5.6terra", "gpt-5.4"]) {
    expect([model, cost(model)]).toEqual([model, 2]);
  }
  expect(cost("gpt-5.5-xhigh")).toBe(2.5);
  expect(cost("gpt-5.5-pro")).toBe(1);
  expect(cost("gpt-5.4-pro")).toBe(1);
  expect(cost("gpt-6-sol", "flex")).toBe(0.5);
  expect(cost("gpt-6-sol", "standard")).toBe(1);
  const tokens = { input: 1_000_000, output: 1_000_000 };
  const standard = await calculateCost("codex", "gpt-5.6-sol", tokens);
  expect(standard).toBeGreaterThan(0);
  expect(await calculateCost("codex", "gpt-5.6-sol-persistent", tokens, { serviceTier: "priority" })).toBeCloseTo(standard * 2);
});

function upstreamSse(reportedTier: string, deltas: number, terminal = "completed") {
  const item = { type: "message", id: "msg_fast", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] };
  const events = [
    ...Array.from({ length: deltas }, () => ({ type: "response.output_text.delta", item_id: "msg_fast", output_index: 0, content_index: 0, delta: "x" })),
    { type: `response.${terminal}`, response: { id: "resp_fast", object: "response", status: terminal, ...(terminal === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}), model: "gpt-6-sol", service_tier: reportedTier, output: [item], usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } } },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

test("routed requests send the right tier and record what upstream actually served", async () => {
  await initTranslators();
  const connection = await createProviderConnection({ provider: "codex", authType: "oauth", accessToken: "fast-mode-token", isActive: true, priority: 1 } as any);
  await replaceSyncedAvailableModelsForConnection("codex", connection.id, [{ id: "gpt-6-sol", name: "fixture" }]);
  const key = await createApiKey("fast-mode-test", "test");
  const usageRows = () => getDbInstance().prepare("SELECT service_tier AS tier FROM usage_history WHERE provider = 'codex' ORDER BY id").all() as Array<{ tier: string }>;
  const previous = globalThis.fetch;
  let outbound: Record<string, unknown> | undefined;
  let reply = "";
  let requests = 0;

  globalThis.fetch = (async (url, options) => {
    if (!String(url).startsWith("https://chatgpt.com/backend-api/codex/responses")) throw new Error("Unexpected outbound request blocked");
    outbound = JSON.parse(String(options?.body));
    return new Response(reply, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;

  const run = async (path: "responses" | "chat/completions", tier: string | undefined, reported: string, stream = true, deltas = 2, terminal = "completed") => {
    clearRoutingTrace();
    reply = upstreamSse(reported, deltas, terminal);
    outbound = undefined;
    const prompt = `fast-mode-prompt-${++requests}`;
    const rows = usageRows().length;
    const response = await handleChat(new Request(`http://localhost/v1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key.key}` },
      body: JSON.stringify({
        model: "codex/gpt-6-sol",
        stream,
        ...(tier ? { service_tier: tier } : {}),
        ...(path === "responses" ? { input: prompt } : { messages: [{ role: "user", content: prompt }] }),
      }),
    }));
    const text = await response.text();
    expect(response.status).toBe(200);
    for (let i = 0; i < 100 && usageRows().length === rows; i++) await Bun.sleep(20);
    expect(usageRows().length).toBe(rows + 1);
    return {
      text,
      sent: outbound!,
      recorded: usageRows().at(-1)!.tier,
      downgrades: (readRoutingTrace() as Array<any>).filter((event) => event.reason === "fastDowngraded"),
      events: readRoutingTrace() as Array<any>,
    };
  };

  try {
    const recorded: string[] = [];
    for (const path of ["responses", "chat/completions"] as const) {
      recorded.push((await run(path, "fast", "default", true, 400)).recorded);
    }
    // Asserted together so a regression shows which of the two streaming paths lost the tier.
    expect(recorded).toEqual(["standard", "standard"]);

    for (const path of ["responses", "chat/completions"] as const) {
      const incomplete = await run(path, "fast", "default", true, 400, "incomplete");
      expect(incomplete.recorded).toBe("standard");
      expect(incomplete.downgrades).toHaveLength(1);

      const downgraded = await run(path, "fast", "default", true, 400);
      expect(downgraded.sent.service_tier).toBe("priority");
      expect(downgraded.recorded).toBe("standard");
      expect(downgraded.downgrades).toHaveLength(1);
      const selected = downgraded.events.find((event) => event.reason === "selected");
      expect(downgraded.downgrades[0].requestId).toBe(selected.requestId);
      expect(downgraded.downgrades[0].account).toBe(selected.account);
      if (path === "chat/completions") expect(downgraded.text).not.toContain("service_tier");

      const honored = await run(path, "priority", "priority", true, 400);
      expect(honored.recorded).toBe("priority");
      expect(honored.downgrades).toHaveLength(0);

      const buffered = await run(path, "fast", "default", false);
      expect(buffered.recorded).toBe("standard");
      expect(buffered.downgrades).toHaveLength(1);
      expect(buffered.text).not.toContain("service_tier");

      const plain = await run(path, undefined, "default");
      expect("service_tier" in plain.sent).toBe(false);
      expect(plain.recorded).toBe("standard");
      expect(plain.downgrades).toHaveLength(0);

      const unknown = await run(path, "ultrafast", "default");
      expect(unknown.sent.service_tier).toBe("ultrafast");
      expect(unknown.downgrades).toHaveLength(0);
    }
  } finally {
    globalThis.fetch = previous;
    clearRoutingTrace();
  }
}, 90000);
