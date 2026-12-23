import { expect, test } from "bun:test";
import { parseStreamResponseImages } from "../open-sse/executors/gemini-web.ts";

const frame = (entries: unknown[], thumbnails: unknown = null) => {
  const candidate: unknown[] = [];
  candidate[12] = [null, thumbnails];
  (candidate[12] as unknown[])[7] = [entries];
  const payload: unknown[] = [];
  payload[4] = [candidate];
  return JSON.stringify([["wrb.fr", null, JSON.stringify(payload)]]);
};
const image = (url: unknown) => [[null, null, null, [null, null, null, url]]];

test("generated image URLs are collected once, at full size, across cumulative frames", () => {
  const raw = [
    ")]}'",
    "123",
    frame([image("https://img.example/a")]),
    "not json wrb.fr",
    frame([image("https://img.example/a"), image(["", "https://img.example/b=w10-h10"]), image("data:x")], "https://thumb.example/t"),
  ].join("\n");
  expect(parseStreamResponseImages(raw)).toEqual(["https://img.example/a=s2048", "https://img.example/b=w10-h10"]);
  expect(parseStreamResponseImages("")).toEqual([]);
});
