import { expect, test } from "bun:test";

test("Antigravity Desktop gateway authenticates Styx keys and preserves OpenAI tool calls in JSON and SSE", async () => {
  const model = "vendor/group/Exact.Model";
  const upstreamKey = "synthetic-inferway-key";
  const messages = [{ role: "user", content: "Read fixture.txt" }];
  const parameters = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
  const tools = [{ type: "function", function: { name: "read_file", parameters } }];
  const call = {
    id: "call_fixture", type: "function",
    function: { name: "read_file", arguments: '{"path":"fixture.txt"}' },
  };
  const calls: { authorization: string | null; body: unknown }[] = [];

  // The transport captures fetch on import. Never delegate to the network, even during boot.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const request = new Request(input, init);
    if (request.url !== "https://api.inferway.ai/v1/chat/completions" || request.method !== "POST") {
      throw new Error("Unexpected outbound request");
    }
    const body = await request.json() as { model: string; stream?: boolean };
    calls.push({ authorization: request.headers.get("authorization"), body });
    const completion = { id: "chatcmpl-fixture", model: body.model };
    if (!body.stream) {
      const message = { role: "assistant", content: null, tool_calls: [call] };
      return Response.json({
        ...completion, object: "chat.completion", choices: [{ index: 0, message, finish_reason: "tool_calls" }],
      });
    }
    const chunk = (delta: object, finish_reason: string | null = null) => {
      const choices = [{ index: 0, delta, finish_reason }];
      return `data: ${JSON.stringify({ ...completion, object: "chat.completion.chunk", choices })}\n\n`;
    };
    const start = { index: 0, ...call, function: { name: call.function.name, arguments: '{"path":' } };
    return new Response(
      chunk({ role: "assistant", tool_calls: [start] }) +
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"fixture.txt"}' } }] }) +
      chunk({}, "tool_calls") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  }) as typeof fetch;

  try {
    await import("./helpers/test-secrets");
    const { createProviderConnection } = await import("../src/lib/db/providers");
    const { replaceSyncedAvailableModelsForConnection } = await import("../src/lib/db/models");
    const { createApiKey, updateApiKeyPermissions } = await import("../src/lib/db/apiKeys");
    const account = await createProviderConnection({
      provider: "inferway", authType: "apikey", name: "Desktop fixture", apiKey: upstreamKey, isActive: true,
    });
    await replaceSyncedAvailableModelsForConnection("inferway", String(account.id), [{ id: model, name: model }]);
    const { key } = await createApiKey("Desktop gateway", "fixture");
    const { default: server } = await import("../server/styx");
    const chat = (token?: string, stream = false) => server.fetch(new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cache-control": "no-cache",
        "user-agent": "antigravity/hub/2.43.1 (aidev_client; os_type=linux; arch=amd64; auth_method=gateway)",
        "x-styx-client": "antigravity-desktop",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ model: `inferway/${model}`, messages, tools, stream }),
    }));

    expect((await chat()).status).toBe(401);
    expect((await chat(upstreamKey)).status).toBe(401);
    const pinned = await createApiKey("Pinned model", "fixture");
    await updateApiKeyPermissions(pinned.id, { allowedEndpoints: ["models"] });
    expect((await chat(pinned.key)).status).toBe(403);
    await updateApiKeyPermissions(pinned.id, { allowedEndpoints: ["chat"], blockedModels: [`inferway/${model}`] });
    expect((await chat(pinned.key)).status).toBe(403);
    expect(calls).toHaveLength(0);

    const json = await chat(key);
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({
      model, object: "chat.completion",
      choices: [{ message: { role: "assistant", tool_calls: [call] }, finish_reason: "tool_calls" }],
    });

    const sse = await chat(key, true);
    expect(sse.status).toBe(200);
    expect(sse.headers.get("content-type")).toContain("text/event-stream");
    const data = (await sse.text()).split(/\r?\n/)
      .filter(line => line.startsWith("data:")).map(line => line.slice(5).trim());
    expect(data.pop()).toBe("[DONE]");
    const chunks = data.map(line => JSON.parse(line));
    const choices = chunks.flatMap(chunk => {
      expect(chunk).toMatchObject({ model, object: "chat.completion.chunk" });
      return chunk.choices;
    });
    const deltas = choices.flatMap(choice => choice.delta.tool_calls ?? []);
    expect(deltas[0]).toMatchObject({ index: 0, id: call.id, type: "function", function: { name: call.function.name } });
    expect(deltas.map(delta => delta.function.arguments).join("")).toBe(call.function.arguments);
    expect(choices.at(-1).finish_reason).toBe("tool_calls");

    expect(calls).toHaveLength(2);
    for (const [index, request] of calls.entries()) {
      expect(request.authorization).toBe(`Bearer ${upstreamKey}`);
      expect(request.body).toMatchObject({ model, messages, tools, stream: index === 1 });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}, 30_000);
