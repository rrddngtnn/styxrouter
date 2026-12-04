export {};

// Keep the real adapter and API serializer under test without contacting an OAuth provider.
process.env.BUN_TEST = "1";
const fetchOriginal = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const target = new URL(input instanceof Request ? input.url : input);
  if (target.href === "https://zcode.z.ai/api/v1/oauth/cli/init" && init?.method === "POST") {
    return Response.json({ code: 0, data: {
      flow_id: "fixture-flow-id",
      authorize_url: "https://example.test/authorize",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      poll_interval_sec: 3,
    } });
  }
  if (target.hostname !== "127.0.0.1") throw new Error("Unexpected external fetch in panel contracts fixture");
  return fetchOriginal(input, init);
}, fetchOriginal);

await import("./ephemeral-server.ts");
