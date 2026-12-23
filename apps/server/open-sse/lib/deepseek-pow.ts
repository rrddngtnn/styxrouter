import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
/* REWRITE: class DeepSeekHashWasm removed */

let _wasmSolver: DeepSeekHashWasm | null = null;
let _wasmInitFailed = false;

async function getWasmSolver(): Promise<DeepSeekHashWasm | null> {
  if (_wasmInitFailed) return null;
  if (_wasmSolver) return _wasmSolver;

  try {
    const solver = new DeepSeekHashWasm();
    const wasmPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "sha3_wasm_bg.wasm");
    await solver.init(wasmPath);
    _wasmSolver = solver;
    return solver;
  } catch {
    _wasmInitFailed = true;
    return null;
  }
}

// ── JS fallback solver (slow — ~5-6s at difficulty 144000) ───────────────

const require = createRequire(import.meta.url);
let _U: any | undefined;
function loadU(): any {
  if (_U === undefined) {
    _U = require("./deepseek-pow-solver.cjs").U;
  }
  return _U;
}

function solveWithJS(challenge: string, prefix: string, difficulty: number): number {
  const U = loadU();
  const createHash = () => {
    const self: any = {};
    self._sponge = new U({ capacity: 256, padding: 6 });
    self.update = (s: string) => {
      self._sponge.absorb(Buffer.from(s, "utf8"));
      return self;
    };
    self.digest = (fmt?: string) => {
      return self._sponge.squeeze(6).toString(fmt || "hex");
    };
    self.copy = () => {
      const c: any = {};
      c._sponge = self._sponge.copy();
      c.update = (s: string) => {
        c._sponge.absorb(Buffer.from(s, "utf8"));
        return c;
      };
      c.digest = (fmt?: string) => {
        return c._sponge.squeeze(6).toString(fmt || "hex");
      };
      return c;
    };
    return self;
  };

  const h = createHash();
  h.update(prefix);

  for (let nonce = 0; nonce < difficulty; nonce++) {
    if (h.copy().update(String(nonce)).digest("hex") === challenge) {
      return nonce;
    }
  }
  return -1;
}

export async function solveDeepSeekPowAsync(
  algorithm: string,
  challenge: string,
  salt: string,
  difficulty: number,
  expireAt: number
): Promise<number> { throw new Error("REWRITE"); }

export function solveDeepSeekPow(
  algorithm: string,
  challenge: string,
  salt: string,
  difficulty: number,
  expireAt: number
): number { throw new Error("REWRITE"); }
