import { expect, test } from "bun:test";
import { resolveDirectHeadersTimeoutMs } from "../open-sse/utils/directResponseStartTimeout";

test("direct response-start headers timeout defaults to 180s for long Node.js LLM prefill", () => {
  expect(resolveDirectHeadersTimeoutMs({})).toBe(180_000);
});

test("direct response-start headers timeout honors explicit override and 0 disable", () => {
  expect(resolveDirectHeadersTimeoutMs({ STYX_DIRECT_HEADERS_TIMEOUT_MS: "0" })).toBe(0);
  expect(resolveDirectHeadersTimeoutMs({ STYX_DIRECT_HEADERS_TIMEOUT_MS: "45000" })).toBe(45_000);
});
