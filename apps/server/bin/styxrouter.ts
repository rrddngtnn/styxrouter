#!/usr/bin/env bun
/**
 * StyxRouter CLI entrypoint.
 *
 * Ensures working directory is the `@styxrouter/server` package root so
 * `tsconfig.json` path aliases (`@/*`, `@styxrouter/open-sse/*`) and `./panel`
 * static assets resolve identically whether started from a git checkout, Docker
 * container, or a global `bun add -g @styxrouter/server` / `bunx @styxrouter/server`
 * installation.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(pkgRoot);

const mod = await import("../server/styx.ts");
const srv = mod.default;
if (srv && typeof srv.fetch === "function") {
  const bun = (globalThis as { Bun?: { serve?: (opts: unknown) => unknown } }).Bun;
  if (typeof bun?.serve === "function") {
    bun.serve(srv);
  } else {
    const { serve } = await import("@hono/node-server");
    const httpServer = serve({
      fetch: srv.fetch,
      port: srv.port,
      hostname: srv.hostname,
    });
    // Match Bun's inference/quota-sync timeout behavior so long SSE streams
    // are not terminated at Node's 5-minute default requestTimeout.
    if ("requestTimeout" in httpServer) httpServer.requestTimeout = 0;
    if ("timeout" in httpServer) httpServer.timeout = 0;
    const shutdown = () => {
      if ("closeIdleConnections" in httpServer && typeof httpServer.closeIdleConnections === "function") {
        httpServer.closeIdleConnections();
      }
      httpServer.close(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
}
