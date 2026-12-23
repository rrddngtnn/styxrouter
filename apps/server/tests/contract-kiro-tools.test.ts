import { expect, test } from "bun:test";
import {
  KIRO_UNSUPPORTED_CONTEXT_1M_MESSAGE,
  KIRO_UNSUPPORTED_CONTEXT_1M_SUFFIX,
  buildKiroPayload,
  hasUnsupportedKiroContextSuffix,
} from "../open-sse/translator/request/openai-to-kiro.ts";
import {
  normalizeKiroToolSchema,
  parseToolInput,
  serializeToolResultContent,
} from "../open-sse/translator/request/openai-to-kiro/messageHelpers.ts";

const MODEL = "claude-sonnet-4.5";
const user = (content: string) => ({ role: "user", content });
const tool = (name: string, extra: object = {}) => ({ type: "function", function: { name, ...extra } });
const build = (tools: unknown[], messages: unknown[] = [user("hi")]) =>
  buildKiroPayload(MODEL, { messages, tools }, true, {}) as any;
const current = (p: any) => p.conversationState.currentMessage.userInputMessage;
const specs = (p: any) => current(p).userInputMessageContext.tools.map((t: any) => t.toolSpecification);

test("tool spec shape for OpenAI and Anthropic declarations", () => {
  const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"] };
  const p = build([
    tool("one", { description: "First", parameters: schema }),
    { name: "two", description: "Second", input_schema: schema },
    { name: "three", description: "Third", parameters: schema },
  ]);
  expect(specs(p)).toEqual([
    { name: "one", description: "First", inputSchema: { json: schema } },
    { name: "two", description: "Second", inputSchema: { json: schema } },
    { name: "three", description: "Third", inputSchema: { json: schema } },
  ]);
});

test("empty or blank descriptions are replaced by non-empty text naming the tool", () => {
  for (const s of specs(build([tool("alpha"), tool("beta", { description: "" }), tool("gamma", { description: " \n " })]))) {
    expect(s.description.trim().length).toBeGreaterThan(0);
    expect(s.description).toContain(s.name);
    expect(s.description.length).toBeLessThan(200);
  }
});

test("descriptions up to 10000 characters stay in the schema", () => {
  const description = "d".repeat(10000);
  const p = build([tool("big", { description })]);
  expect(specs(p)[0].description).toBe(description);
  expect(current(p).content).not.toContain(description);
});

test("longer descriptions move into the current turn and leave a short pointer", () => {
  const a = "A".repeat(10001);
  const b = "B".repeat(15000);
  const p = build([tool("first_tool", { description: a }), tool("small", { description: "ok" }), tool("second_tool", { description: b })]);
  const [s1, s2, s3] = specs(p);
  for (const s of [s1, s3]) {
    expect(s.description.length).toBeLessThan(500);
    expect(s.description).toContain(s.name);
  }
  expect(s2.description).toBe("ok");
  const content: string = current(p).content;
  expect(content.split(a).length).toBe(2);
  expect(content.split(b).length).toBe(2);
  expect(content.indexOf(a)).toBeLessThan(content.indexOf(b));
  expect(content.indexOf(b)).toBeLessThan(content.lastIndexOf("hi"));
  expect(JSON.stringify(p.conversationState.history)).not.toContain("AAAA");
  expect(Object.keys(current(p)).sort()).toEqual(["content", "modelId", "origin", "userInputMessageContext"]);
});

test("in multi-turn requests tools and their long docs live on the current turn only", () => {
  const doc = "Z".repeat(10001);
  const p = build(
    [tool("t", { description: doc })],
    [user("first"), { role: "assistant", content: "reply" }, user("second")]
  );
  expect(current(p).content).toContain(doc);
  expect(current(p).content).toContain("second");
  expect(specs(p)[0].name).toBe("t");
  const history = JSON.stringify(p.conversationState.history);
  expect(history).not.toContain("ZZZZ");
  expect(history).not.toContain("toolSpecification");
});

test("long docs survive when there is no user turn", () => {
  const doc = "Q".repeat(10001);
  const p = build([tool("t", { description: doc })], [{ role: "assistant", content: "only" }]);
  expect(current(p).content).toContain(doc);
  expect(specs(p).length).toBe(1);
});

test("tools are synthesised from history when none are declared", () => {
  const p = build(
    [],
    [user("q"), { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "seen", arguments: "{}" } }] }, { role: "tool", tool_call_id: "c1", content: "r" }]
  );
  const [s] = specs(p);
  expect(s.name).toBe("seen");
  expect(s.description).toContain("seen");
  expect(s.inputSchema.json).toEqual({ type: "object", properties: {} });
});

const fallback = { type: "object", properties: {} };

test("non-object schemas become an empty object schema", () => {
  for (const bad of [null, undefined, "x", 3, true, [], [{ type: "string" }]]) {
    expect(normalizeKiroToolSchema(bad)).toEqual(fallback);
  }
  for (const bad of ["x", 3, true, [1]]) {
    expect(specs(build([tool("t", { description: "d", parameters: bad })]))[0].inputSchema.json).toEqual(fallback);
  }
  expect(specs(build([tool("t", { description: "d" })]))[0].inputSchema.json).toEqual({});
  expect(normalizeKiroToolSchema({})).toEqual({});
});

test("empty required and additionalProperties are removed at every depth without mutating input", () => {
  const input = {
    type: "object",
    required: [],
    additionalProperties: false,
    properties: {
      nested: {
        type: "object",
        required: [],
        additionalProperties: { type: "string" },
        properties: { deep: { type: "object", required: [], properties: {} } },
      },
      list: { type: "array", items: { type: "object", required: [], additionalProperties: true } },
      union: { anyOf: [{ type: "object", required: [], additionalProperties: false }, { type: "null" }] },
      keep: { type: "object", required: ["x"], default: null, enum: ["a", 1, null] },
    },
  };
  const copy = structuredClone(input);
  const expected = {
    type: "object",
    properties: {
      nested: { type: "object", properties: { deep: { type: "object", properties: {} } } },
      list: { type: "array", items: { type: "object" } },
      union: { anyOf: [{ type: "object" }, { type: "null" }] },
      keep: { type: "object", required: ["x"], default: null, enum: ["a", 1, null] },
    },
  };
  expect(normalizeKiroToolSchema(input)).toEqual(expected);
  expect(input).toEqual(copy);
  expect(specs(build([tool("t", { description: "d", parameters: input })]))[0].inputSchema.json).toEqual(expected);
});

test("property names that collide with keywords are preserved, non-object property schemas are replaced", () => {
  expect(
    normalizeKiroToolSchema({ properties: { required: { type: "array" }, additionalProperties: { type: "string" }, flag: true } })
  ).toEqual({ properties: { required: { type: "array" }, additionalProperties: { type: "string" }, flag: fallback } });
});

test("tool input parsing and result serialisation", () => {
  const obj = { a: 1 };
  expect(parseToolInput(obj)).toBe(obj);
  expect(parseToolInput(' {"a":1} ')).toEqual(obj);
  for (const v of ["", "[1]", "1", "{bad", [1], 4, null]) expect(parseToolInput(v)).toEqual({});
  expect(serializeToolResultContent("x")).toBe("x");
  for (const v of ["", null, undefined, []]) expect(serializeToolResultContent(v)).toBe("(no output)");
  expect(serializeToolResultContent({ a: 1 })).toBe('{"a":1}');
  expect(
    serializeToolResultContent([{ type: "text", text: "a" }, { type: "image", source: { media_type: "image/png" } }, { type: "j", v: 1 }, {}, null])
  ).toBe('a\n[image: image/png]\n{"type":"j","v":1}');
});

test("1M context suffix is refused", () => {
  expect(KIRO_UNSUPPORTED_CONTEXT_1M_SUFFIX).toBe("[1m]");
  expect(hasUnsupportedKiroContextSuffix("kr/x[1M]")).toBe(true);
  expect(hasUnsupportedKiroContextSuffix("kr/x")).toBe(false);
  expect(hasUnsupportedKiroContextSuffix(null)).toBe(false);
  expect(() => buildKiroPayload("x[1m]", { messages: [] }, true, {})).toThrow(KIRO_UNSUPPORTED_CONTEXT_1M_MESSAGE);
});
