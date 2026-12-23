/**
 * Proof-of-work solver for the `DeepSeekHashV1` challenge: find the nonce in [0, difficulty)
 * whose hash of "{salt}_{expireAt}_{nonce}" equals the challenge digest.
 *
 * The hash is a SHA3-256 style sponge (rate 136, domain byte 0x06, 32-byte output) over
 * Keccak-f[1600] with round 0 left out. Each 64-bit lane is kept as two 32-bit words
 * (low word first) so the whole search runs on integer arithmetic.
 */

const ALGORITHM = "DeepSeekHashV1";
const RATE_BYTES = 136;
const STATE_WORDS = 50;
const DIGEST_WORDS = 8;
const NONCES_PER_SLICE = 4000;

/** Round constants as [low, high] word pairs, derived from the Keccak LFSR. */
const ROUND_CONSTANTS = (() => {
  const words = new Int32Array(48);
  let lfsr = 1;
  for (let round = 0; round < 24; round++) {
    for (let j = 0; j < 7; j++) {
      if (lfsr & 1) {
        const bit = (1 << j) - 1;
        words[round * 2 + (bit >>> 5)] |= 1 << (bit & 31);
      }
      lfsr = ((lfsr << 1) ^ ((lfsr >>> 7) * 0x71)) & 0xff;
    }
  }
  return words;
})();

/** For each source lane: the rotation (rho) and the destination lane (pi). */
const { ROTATION, DESTINATION } = (() => {
  const rotation = new Uint8Array(25);
  const destination = new Uint8Array(25);
  let x = 1;
  let y = 0;
  for (let t = 0; t < 24; t++) {
    rotation[x + 5 * y] = (((t + 1) * (t + 2)) / 2) % 64;
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
  for (let col = 0; col < 5; col++) {
    for (let row = 0; row < 5; row++) {
      destination[col + 5 * row] = row + 5 * ((2 * col + 3 * row) % 5);
    }
  }
  return { ROTATION: rotation, DESTINATION: destination };
})();

/** Applies rounds 1..23 to `a`; `b` and `parity` are caller-owned scratch space. */
function permute(a: Int32Array, b: Int32Array, parity: Int32Array): void {
  for (let round = 1; round < 24; round++) {
    for (let w = 0; w < 10; w++) {
      parity[w] = a[w] ^ a[w + 10] ^ a[w + 20] ^ a[w + 30] ^ a[w + 40];
    }
    for (let x = 0; x < 5; x++) {
      const left = ((x + 4) % 5) * 2;
      const right = ((x + 1) % 5) * 2;
      const lo =
        parity[left] ^ ((parity[right] << 1) | (parity[right + 1] >>> 31));
      const hi =
        parity[left + 1] ^ ((parity[right + 1] << 1) | (parity[right] >>> 31));
      for (let w = x * 2; w < STATE_WORDS; w += 10) {
        a[w] ^= lo;
        a[w + 1] ^= hi;
      }
    }

    for (let lane = 0; lane < 25; lane++) {
      let shift = ROTATION[lane];
      let lo = a[lane * 2];
      let hi = a[lane * 2 + 1];
      if (shift >= 32) {
        const swap = lo;
        lo = hi;
        hi = swap;
        shift -= 32;
      }
      const to = DESTINATION[lane] * 2;
      if (shift === 0) {
        b[to] = lo;
        b[to + 1] = hi;
      } else {
        b[to] = (lo << shift) | (hi >>> (32 - shift));
        b[to + 1] = (hi << shift) | (lo >>> (32 - shift));
      }
    }

    for (let row = 0; row < STATE_WORDS; row += 10) {
      const b0 = b[row];
      const b1 = b[row + 1];
      const b2 = b[row + 2];
      const b3 = b[row + 3];
      const b4 = b[row + 4];
      const b5 = b[row + 5];
      const b6 = b[row + 6];
      const b7 = b[row + 7];
      const b8 = b[row + 8];
      const b9 = b[row + 9];
      a[row] = b0 ^ (~b2 & b4);
      a[row + 1] = b1 ^ (~b3 & b5);
      a[row + 2] = b2 ^ (~b4 & b6);
      a[row + 3] = b3 ^ (~b5 & b7);
      a[row + 4] = b4 ^ (~b6 & b8);
      a[row + 5] = b5 ^ (~b7 & b9);
      a[row + 6] = b6 ^ (~b8 & b0);
      a[row + 7] = b7 ^ (~b9 & b1);
      a[row + 8] = b8 ^ (~b0 & b2);
      a[row + 9] = b9 ^ (~b1 & b3);
    }

    a[0] ^= ROUND_CONSTANTS[round * 2];
    a[1] ^= ROUND_CONSTANTS[round * 2 + 1];
  }
}

function xorByte(state: Int32Array, offset: number, byte: number): void {
  state[offset >>> 2] ^= byte << ((offset & 3) * 8);
}

function parseDigest(hex: string): Int32Array | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const words = new Int32Array(DIGEST_WORDS);
  for (let i = 0; i < 32; i++)
    xorByte(words, i, parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return words;
}

type RangeSearch = (from: number, to: number) => number;

/** Absorbs the fixed prefix once and returns a function that scans a range of nonces. */
function createSearch(prefix: string, target: Int32Array): RangeSearch {
  const state = new Int32Array(STATE_WORDS);
  const scratch = new Int32Array(STATE_WORDS);
  const parity = new Int32Array(10);
  const base = new Int32Array(STATE_WORDS);

  let prefixOffset = 0;
  for (const byte of new TextEncoder().encode(prefix)) {
    xorByte(base, prefixOffset++, byte);
    if (prefixOffset === RATE_BYTES) {
      permute(base, scratch, parity);
      prefixOffset = 0;
    }
  }

  return (from, to) => {
    for (let nonce = from; nonce < to; nonce++) {
      state.set(base);
      let offset = prefixOffset;
      const digits = String(nonce);
      for (let i = 0; i < digits.length; i++) {
        xorByte(state, offset++, digits.charCodeAt(i));
        if (offset === RATE_BYTES) {
          permute(state, scratch, parity);
          offset = 0;
        }
      }
      xorByte(state, offset, 0x06);
      xorByte(state, RATE_BYTES - 1, 0x80);
      permute(state, scratch, parity);

      let word = 0;
      while (word < DIGEST_WORDS && state[word] === target[word]) word++;
      if (word === DIGEST_WORDS) return nonce;
    }
    return -1;
  };
}

function assertAlgorithm(algorithm: string): void {
  if (algorithm !== ALGORITHM) {
    throw new Error(`Unsupported DeepSeek PoW algorithm: ${algorithm}`);
  }
}

/** Solves in slices, yielding to the event loop between them. Returns -1 if unsolvable. */
export async function solveDeepSeekPowAsync(
  algorithm: string,
  challenge: string,
  salt: string,
  difficulty: number,
  expireAt: number,
): Promise<number> {
  assertAlgorithm(algorithm);
  const target = parseDigest(challenge.toLowerCase());
  if (!target) return -1;

  const search = createSearch(`${salt}_${expireAt}_`, target);
  for (let from = 0; from < difficulty; from += NONCES_PER_SLICE) {
    if (from > 0) await new Promise<void>((resolve) => setImmediate(resolve));
    const found = search(from, Math.min(from + NONCES_PER_SLICE, difficulty));
    if (found >= 0) return found;
  }
  return -1;
}

/** Blocking variant; the challenge must be lowercase hex. Returns -1 if unsolvable. */
export function solveDeepSeekPow(
  algorithm: string,
  challenge: string,
  salt: string,
  difficulty: number,
  expireAt: number,
): number {
  assertAlgorithm(algorithm);
  const target = parseDigest(challenge);
  return target
    ? createSearch(`${salt}_${expireAt}_`, target)(0, difficulty)
    : -1;
}
