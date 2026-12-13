import { expect, mock, test } from "bun:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { checkEmbeddedPort } from "../src/lib/services/portProbe";

const setToolStatus = mock(async () => true);
mock.module("@/lib/db/versionManager", () => ({
  getServiceRow: async () => null,
  setToolStatus,
}));
const { ServiceSupervisor } = await import("../src/lib/services/ServiceSupervisor");

test("embedded 9router refuses a foreign listener and starts once after release", async () => {
  let requests = 0;
  const listener = createServer((_, res) => {
    requests++;
    res.writeHead(200, { server: "nginx" }).end("OK");
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address() as { port: number };
  const spawnArgs = mock(() => ({
    command: process.execPath,
    args: ["--no-env-file", "-e", `Bun.serve({hostname:'127.0.0.1',port:${port},fetch:()=>new Response('OK')})`],
    cwd: process.cwd(),
    env: {},
  }));
  const supervisor = new ServiceSupervisor({
    tool: "9router", port, spawnArgs,
    healthUrl: () => `http://127.0.0.1:${port}/health`,
    healthIntervalMs: 500, stopTimeoutMs: 1000, logsBufferBytes: 4096,
  });
  process.env.STYX_ADOPT_EXISTING_SERVICE = "1";
  try {
    const blocked = await supervisor.start();
    expect(blocked).toMatchObject({ state: "error", adopted: false, pid: null, port });
    expect(blocked.lastError).toContain(`Port ${port} is already in use`);
    expect(setToolStatus).toHaveBeenCalledWith("9router", "error", undefined, blocked.lastError);
    expect(spawnArgs).not.toHaveBeenCalled();
    expect(requests).toBe(0);
    await new Promise<void>((resolve) => listener.close(() => resolve()));

    const [first, second] = await Promise.all([supervisor.start(), supervisor.start()]);
    expect(first).toMatchObject({ state: "running", port, health: "healthy", adopted: false });
    expect(second.pid).toBe(first.pid);
    expect(spawnArgs).toHaveBeenCalledTimes(1);
  } finally {
    delete process.env.STYX_ADOPT_EXISTING_SERVICE;
    if (listener.listening) listener.close();
    await supervisor.stop();
  }
});

test("invalid or mismatched bind targets fail closed", async () => {
  for (const port of [0, -1, 65536, 123.5, NaN]) {
    expect((await checkEmbeddedPort(port, `http://127.0.0.1:${port}`)).action).toBe("error");
  }
  expect((await checkEmbeddedPort(20130, "http://127.0.0.1:20131")).action).toBe("error");
});
