import { databaseJobStats } from "../src/lib/db/jobQueue.ts";

// Fixed-size, process-local diagnostics. Never retain request data or URLs.
const intervalMs = 250;
const slowMs = 500;
const windowMs = 60_000;
const reports = {
  overview: { hits: 0, misses: 0, lastMs: 0, maxMs: 0 },
  full: { hits: 0, misses: 0, lastMs: 0, maxMs: 0 },
};
let lastWarning = -Infinity;
let stalls = 0;
let lastStallAt: string | null = null;
let peakMs = 0;
const samples: { at: number; lag: number }[] = [];
let previous = performance.now();

// Timer lateness, not the full interval. This also works on Bun runtimes
// where perf_hooks.monitorEventLoopDelay is not implemented.
const timer = setInterval(() => {
  const now = performance.now();
  const lag = Math.max(0, Math.round(now - previous - intervalMs));
  previous = now;
  samples.push({ at: now, lag });
  while (samples.length > 250 || samples[0].at < now - windowMs) samples.shift();
  peakMs = Math.max(peakMs, lag);
  if (lag < slowMs) return;
  stalls++;
  lastStallAt = new Date().toISOString();
  if (now - lastWarning >= windowMs) {
    lastWarning = now;
    console.warn(`[LATENCY] event_loop_delay_ms=${lag} stalls=${stalls}`);
  }
}, intervalMs);
timer.unref?.();

export function recordAnalyticsTiming(overview: boolean, hit: boolean, elapsed: number) {
  const stats = overview ? reports.overview : reports.full;
  stats[hit ? "hits" : "misses"]++;
  stats.lastMs = Math.round(elapsed * 10) / 10;
  stats.maxMs = Math.max(stats.maxMs, stats.lastMs);
}

export function latencySnapshot() {
  const cutoff = performance.now() - windowMs;
  const recent = samples.filter(s => s.at >= cutoff).map(s => s.lag).sort((a, b) => a - b);
  return {
    eventLoop: {
      intervalMs, windowMs, samples: recent.length, slowMs, stalls, lastStallAt, peakMs,
      p95Ms: recent[Math.ceil(recent.length * 0.95) - 1] ?? null,
      maxMs: recent.at(-1) ?? null,
    },
    analytics: reports,
    databaseWorker: databaseJobStats(),
  };
}
