import { expect, test } from "bun:test";
import {
  appendSearchCitations,
  cleanDeepSeekToken,
  formatStreamContent,
  isSearchModel,
  isThinkingModel,
} from "../open-sse/executors/deepseek-web/stream-format.ts";

test("thinking model flag", () => {
  for (const m of ["deepseek-think", "DeepSeek-R1", "deepseek-reasoner", "REASON"]) expect(isThinkingModel(m)).toBe(true);
  for (const m of ["deepseek-chat", "deepseek-search", "fold", ""]) expect(isThinkingModel(m)).toBe(false);
});

test("search model flag", () => {
  for (const m of ["deepseek-search", "X-SEARCH-silent", "deepseek-fold"]) expect(isSearchModel(m)).toBe(true);
  for (const m of ["deepseek-chat", "deepseek-r1", ""]) expect(isSearchModel(m)).toBe(false);
});

test("token cleanup", () => {
  expect(cleanDeepSeekToken("aFINISHEDbFINISHED")).toBe("ab");
  expect(cleanDeepSeekToken("finished")).toBe("finished");
  expect(cleanDeepSeekToken("SEARCH hello")).toBe("hello");
  expect(cleanDeepSeekToken("web_search\n hello")).toBe("hello");
  // only the shorter keyword is consumed from the longer one
  expect(cleanDeepSeekToken("Searching hello")).toBe("ing hello");
  expect(cleanDeepSeekToken("FINISHEDSEARCH x")).toBe("x");
  expect(cleanDeepSeekToken("do SEARCH now")).toBe("do SEARCH now");
  expect(cleanDeepSeekToken("  keep  ")).toBe("  keep  ");
});

test("citation markers depend on the model", () => {
  const raw = "a[citation:1]b[citation:23]FINISHED";
  expect(formatStreamContent(raw, "deepseek-chat")).toBe("a[citation:1]b[citation:23]");
  expect(formatStreamContent(raw, "deepseek-search")).toBe("a[1]b[23]");
  expect(formatStreamContent(raw, "deepseek-fold")).toBe("a[1]b[23]");
  expect(formatStreamContent(raw, "DeepSeek-Search-Silent")).toBe("ab");
  expect(formatStreamContent("[citation:x]", "deepseek-search")).toBe("[citation:x]");
});

test("citation list is filtered, sorted and newline separated", () => {
  const results = [
    { cite_index: 2, title: "B", url: "https://b" },
    { title: "none", url: "https://n" },
    { cite_index: 0, title: "zero", url: "https://z" },
    { cite_index: 1, title: "A", url: "https://a" },
  ];
  expect(appendSearchCitations(results, "deepseek-chat")).toBe("[1]: [A](https://a)\n[2]: [B](https://b)");
  expect(appendSearchCitations([{ cite_index: 1 }], "m")).toBe("[1]: [undefined](undefined)");
  expect(appendSearchCitations(results, "deepseek-SEARCH-SILENT")).toBe("");
  expect(appendSearchCitations([], "deepseek-search")).toBe("");
  expect(appendSearchCitations([{ title: "x" }], "deepseek-search")).toBe("");
});
