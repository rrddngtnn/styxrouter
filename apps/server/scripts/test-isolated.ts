#!/usr/bin/env bun
// Bun shares a module cache and process.env across test files. Run each file in
// its own process, with an isolated home and data directory before any imports.
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

const serverDir = resolve(import.meta.dir, "..");
const inputs = process.argv.slice(2);
const listOnly = inputs[0] === "--list";
if (listOnly) inputs.shift();
const shard = inputs[0] === "--ci-shard";
if (shard) inputs.shift();
const spec = shard ? inputs.shift() : undefined;
let files: string[] = [];
function collect(input: string) {
  const full = isAbsolute(input) ? input : resolve(serverDir, input);
  if (statSync(full).isDirectory()) {
    for (const name of readdirSync(full).sort()) {
      const child = join(full, name);
      if (statSync(child).isDirectory() || /\.(test|spec)\.[cm]?[jt]sx?$/.test(child)) collect(child);
    }
  } else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(full)) files.push(full);
  else throw new Error(`Not a test file: ${input}`);
}
for (const input of inputs.length ? inputs : ["tests"]) collect(input);
if (!files.length) throw new Error("No test files found");

// Keep the local runner serial. CI uses independent machines, not concurrent
// processes sharing ports, a working directory, or the same SQLite fixtures.
const label = (file: string) => relative(serverDir, file).replaceAll("\\", "/");
if (shard) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(spec ?? "");
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || total < 2 || total > 64 || index > total) throw new Error("Invalid --ci-shard N/TOTAL");
  if (new Set(files).size !== files.length) throw new Error("Overlapping test inputs");

  // Rough seconds for the slowest fixtures from a full run. Hints only: an
  // unknown file always gets assigned, and a stale hint cannot skip a test.
  const slow = new Map<string, number>([
    ["token-health-observability-sdd", 33], ["panel-model-test-regression", 22],
    ["provider-model-probe-integration", 17], ["account-model-probe", 16],
    ["inference-idle-timeout-regression", 13], ["opencode-native-http-contract", 13],
    ["version-refresh-independent-regression", 11], ["augment-api-http", 10],
    ["generic-429-http-regression", 9], ["routing-trace-correlation-regression", 9],
    ["routing-trace-fetch-provenance", 9], ["routing-trace-nonstream-independent", 9],
    ["routing-trace-upstream-outcomes-regression", 9],
  ]);
  const buckets: string[][] = Array.from({ length: total }, () => []);
  const loads = Array<number>(total - 1).fill(0);
  const ordinary: { file: string; weight: number }[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (/\b(?:CHROMIUM_PATH|CHROME_PATH|PLAYWRIGHT_MODULE)\b|["']caddy["']/.test(source)) {
      buckets[0].push(file);
    } else {
      const key = label(file).replace(/^tests\//, "").replace(/\.test\.ts$/, "");
      ordinary.push({ file, weight: slow.get(key) ?? (source.includes("--noEmit") ? 15 : 1) });
    }
  }
  for (const { file, weight } of ordinary.sort((a, b) => b.weight - a.weight)) {
    const lightest = loads.indexOf(Math.min(...loads));
    buckets[lightest + 1].push(file);
    loads[lightest] += weight;
  }
  if (buckets.some(bucket => !bucket.length)) throw new Error("Empty CI shard");
  const all = files.length;
  files = buckets[index - 1];
  if (!listOnly) {
    console.log(`Server shard ${spec}: ${files.length} of ${all} files`);
    if (index === 1 && (!existsSync(process.env.CHROMIUM_PATH ?? "") ||
        !existsSync(process.env.PLAYWRIGHT_MODULE ?? "") || !Bun.which("caddy"))) {
      throw new Error("CI fixture shard requires Chromium, Playwright and Caddy");
    }
  }
}
if (listOnly) {
  console.log(JSON.stringify(files.map(label)));
  process.exit(0);
}

const root = mkdtempSync(join(tmpdir(), "styx-tests-"));
const failed: string[] = [];
const timings: { file: string; ms: number }[] = [];
try {
  for (const [index, file] of files.entries()) {
    const start = performance.now();
    const sandbox = join(root, String(index));
    const home = join(sandbox, "home");
    const temp = join(sandbox, "tmp");
    const data = join(sandbox, "data");
    const work = join(sandbox, "work");
    for (const dir of [home, temp, data, work]) mkdirSync(dir, { recursive: true });
    // Preserve common server-relative paths without exposing top-level dotenv files.
    // These links are compatibility aids, not a write or security boundary.
    for (const name of readdirSync(serverDir)) {
      if (/^\.env(?:\.|$)/i.test(name)) continue;
      symlinkSync(join(serverDir, name), join(work, name));
    }
    // The legacy integration tests declare fixed PORT constants and poll health;
    // never let them mistake an existing listener for their own server.
    const source = readFileSync(file, "utf8");
    const ports = [...source.matchAll(/\bconst\s+PORT\s*=\s*(\d+)\s*;/g)].map((m) => Number(m[1]));
    let collision = false;
    for (const port of ports.filter((p) => p > 0 && p <= 65535)) {
      const available = await new Promise<boolean>((done) => {
        const probe = createServer();
        probe.once("error", () => done(false));
        probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => probe.close(() => done(true)));
      });
      if (!available) { console.error(`Refusing ${file}: fixed port ${port} is unavailable`); collision = true; }
    }
    if (collision) { failed.push(label(file)); continue; }
    // Do not forward application secrets, path overrides, or runtime injection flags.
    // Fixtures may explicitly provide synthetic keys to their own subprocesses.
    // The default inherited cwd is dotenv-free. Explicit cwd changes, symlinks,
    // and absolute paths can reach the source tree: this is not an OS sandbox.
    const child = Bun.spawnSync([process.execPath, "test", "--no-env-file", file], {
      cwd: work,
      env: { PATH: process.env.PATH || "/usr/bin:/bin", NODE_ENV: "test", STYX_ISOLATED_TEST: "1", HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
        APP_LOG_FILE_PATH: join(data, "app.log"),
        XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
        XDG_CACHE_HOME: join(home, ".cache"), CURSOR_DATA_DIR: join(data, "cursor"),
        QODER_CLI_CONFIG_DIR: join(data, "qoder"), STYX_DATA_DIR: data,
        VIBEPROXY_DATA_DIR: data, DATA_DIR: data,
        // No secrets seeded here on purpose: the runner drops inherited secrets so
        // each test starts from a clean environment (asserted by
        // runner-clean-env-regression.test.ts). A test that needs JWT_SECRET,
        // API_KEY_SECRET, STORAGE_ENCRYPTION_KEY or INITIAL_PASSWORD must set them
        // itself (process.env.X = ...) before importing the server.
        STYX_TEST_MODE: "1",
        ...Object.fromEntries(["PLAYWRIGHT_MODULE", "CHROMIUM_PATH", "LD_LIBRARY_PATH", "STYX_BROWSER_TMPDIR"].filter(key => process.env[key]).map(key => [key, process.env[key]])) },
      stdin: "inherit", stdout: "inherit", stderr: "inherit",
    });
    timings.push({ file: label(file), ms: Math.round(performance.now() - start) });
    if (child.exitCode !== 0) failed.push(label(file));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\nIsolated test files: ${files.length - failed.length} passed, ${failed.length} failed (${files.length} total)`);
if (shard) console.log("Slowest files (ms):", JSON.stringify(timings.sort((a, b) => b.ms - a.ms).slice(0, 5)));
if (failed.length) {
  console.error("Failed test files:", JSON.stringify(failed));
  process.exitCode = 1;
}
