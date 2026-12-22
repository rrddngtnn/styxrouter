import { expect, test } from "bun:test";
import { Hono } from "hono";

process.env.JWT_SECRET ||= "codex-catalog-fixture-secret-0123456789";
const { toCodexCatalog } = await import("../server/codexCatalog");
const { requireAuth } = await import("../server/auth");

test("maps chat models to the Codex catalog schema", () => {
  const { models } = toCodexCatalog([
    {
      id: "claude/opus",
      name: "Opus",
      type: "chat",
      context_length: 1000000,
      input_modalities: ["text", "image", "pdf"],
      capabilities: { effort_tiers: ["low", "medium", "high"] },
    },
    { id: "codex/model-high", capabilities: { fixed_effort: "high" } },
    { id: "Muse", type: "chat" },
    { id: "img/model", type: "image" },
  ]);
  expect(models.map((m) => [m.slug, m.visibility])).toEqual([
    ["claude/opus", "list"],
    ["codex/model-high", "hide"],
    ["Muse", "list"],
  ]);
  expect(models[0]).toMatchObject({
    display_name: "Opus",
    default_reasoning_level: "medium",
    context_window: 1000000,
    input_modalities: ["text", "image"],
  });
  expect(models[0].supported_reasoning_levels.map((l) => l.effort)).toEqual(["low", "medium", "high"]);
  expect(models[2].supported_reasoning_levels).toEqual([]);
  expect(models[2]).not.toHaveProperty("context_window");
  expect(models[2].base_instructions).toStartWith("You are a coding agent");
});

test("the Codex catalog requires an API key", async () => {
  const app = new Hono();
  app.use("*", requireAuth);
  app.get("/v1/codex/models", (c) => c.json({ models: [] }));
  expect((await app.request("/v1/codex/models")).status).toBe(401);
  const bad = await app.request("/v1/codex/models", { headers: { authorization: "Bearer nope" } });
  expect(bad.status).toBe(401);
});
