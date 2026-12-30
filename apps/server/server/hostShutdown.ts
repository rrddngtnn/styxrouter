import { drainDatabaseJobs } from "../src/lib/db/jobQueue.ts";
import { markServerStopping } from "../src/lib/serverLifecycle.ts";

// The Hono hosts own their listeners. Stop accepting requests first, then
// finish artifact writes (which submit SQL summaries) before sealing the queue.
export function registerHostShutdown(stop: () => Promise<void>) {
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    markServerStopping();
    try {
      await stop();
      const { closeCallLogSaves } = await import("../src/lib/usage/callLogs.ts");
      await closeCallLogSaves();
      await drainDatabaseJobs();
      const { stopSpendBatchWriter } = await import("../src/lib/spend/batchWriter.ts");
      const result = await stopSpendBatchWriter();
      if (result.requeued) throw new Error("Pending spend entries");
      process.exit(0);
    } catch {
      console.error("[Shutdown] Failed to drain pending writes");
      process.exit(1);
    }
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

export function startBunHost(config: unknown) {
  const bun = (globalThis as { Bun?: { serve(options: unknown): { stop(force: boolean): Promise<void> } } }).Bun;
  if (!bun) throw new Error("Bun HTTP runtime unavailable");
  const server = bun.serve(config);
  registerHostShutdown(() => server.stop(false));
}
