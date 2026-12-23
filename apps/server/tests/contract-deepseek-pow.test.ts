import { expect, test } from "bun:test";
import { solveDeepSeekPow, solveDeepSeekPowAsync } from "../open-sse/lib/deepseek-pow.ts";

// [salt, expireAt, difficulty, target digest, expected answer]
const vectors: Array<[string, number, number, string, number]> = [
  ["salt", 1700000000, 100, "eb1554b3f98c63cde3da0be54e8e8d6f0328c6a78ebb096aad42b9d406546c45", 0],
  ["salt", 1700000000, 100, "5013d0ba33b12e18f572058fd0c9bf8d0b8e1d036f9e03c340672f511630b23a", 7],
  ["a1b2c3", 1735689600123, 5000, "1add594bf41993943ea37c92a5b7e5e5fcdf65163776364fe50a4be87852588a", 1234],
  ["s", 1, 100, "0e29f2f125cc4c2b3be8b81817f746707981ebcb15695350ffed601d0a530413", 99],
  // the answer would be 100, which is outside the searched range [0, difficulty)
  ["s", 1, 100, "046089eec075141c2563061d9236a721bfa5b885fee57fd680c9a3a83862c17c", -1],
  ["s", 1, 20, "0".repeat(64), -1],
  ["s", 1, 20, "zz", -1],
  ["s", 1, 20, "", -1],
  ["salt", 1700000000, 0, "eb1554b3f98c63cde3da0be54e8e8d6f0328c6a78ebb096aad42b9d406546c45", -1],
];

test("async solver returns the known answers", async () => {
  for (const [salt, expireAt, difficulty, target, answer] of vectors) {
    expect(await solveDeepSeekPowAsync("DeepSeekHashV1", target, salt, difficulty, expireAt)).toBe(answer);
  }
});

test("sync solver returns the known answers", () => {
  for (const [salt, expireAt, difficulty, target, answer] of vectors) {
    expect(solveDeepSeekPow("DeepSeekHashV1", target, salt, difficulty, expireAt)).toBe(answer);
  }
});

test("repeated and interleaved async calls do not disturb each other", async () => {
  const picked = [vectors[1], vectors[2], vectors[4], vectors[3]];
  for (let round = 0; round < 20; round++) {
    const got = await Promise.all(
      picked.map(([s, e, d, t]) => solveDeepSeekPowAsync("DeepSeekHashV1", t, s, d, e))
    );
    expect(got).toEqual([7, 1234, -1, 99]);
  }
});

test("hex case of the target: async ignores it, sync does not", async () => {
  const upper = "5A75272FE5CF0635B8CDCA8094DE8352FFEFB785B3075D8116B18BF5788E8DBC";
  expect(await solveDeepSeekPowAsync("DeepSeekHashV1", upper, "s", 20, 1)).toBe(5);
  expect(solveDeepSeekPow("DeepSeekHashV1", upper, "s", 20, 1)).toBe(-1);
});

test("sync solver handles a non-ASCII salt", () => {
  const target = "94c2cc525f90f3ac8ee6e9392b56308317c8ee447c5d97a761c148a53aa58d5c";
  expect(solveDeepSeekPow("DeepSeekHashV1", target, "sel-é盐", 100, 42)).toBe(99);
});

test("any other algorithm name is rejected", async () => {
  expect(() => solveDeepSeekPow("Other", "", "s", 1, 1)).toThrow("Other");
  await expect(solveDeepSeekPowAsync("deepseekhashv1", "", "s", 1, 1)).rejects.toThrow("deepseekhashv1");
});
