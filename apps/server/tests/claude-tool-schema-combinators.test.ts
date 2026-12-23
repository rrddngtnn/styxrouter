import { expect, test } from "bun:test";
import { sanitizeClaudeToolSchemas } from "../open-sse/translator/helpers/schemaCoercion.ts";
import { openaiToClaudeRequest } from "../open-sse/translator/request/openai-to-claude.ts";

// Shapes of the Codex Desktop tools `automation_update` and `remove_attachment`.
const automation = {
  type: "object",
  properties: {},
  oneOf: [
    { $ref: "#/$defs/create" },
    {
      type: "object",
      properties: { mode: { type: "string", const: "delete" }, id: { type: "string" } },
      required: ["mode", "id"],
      additionalProperties: false,
    },
  ],
  $defs: {
    create: {
      type: "object",
      properties: {
        mode: { type: "string", const: "create" },
        name: { type: "string" },
        target: { oneOf: [{ type: "string" }, { type: "null" }] },
      },
      required: ["mode", "name"],
    },
  },
};
const attachment = {
  type: "object",
  properties: { id: { type: "string" }, path: { type: "string" } },
  oneOf: [{ required: ["id"] }, { required: ["path"] }],
};

const flatten = (input_schema: unknown) =>
  (sanitizeClaudeToolSchemas([{ name: "t", input_schema }]) as any)[0].input_schema;

test("top-level combinators are folded without losing fields", () => {
  const schema = flatten(automation);
  expect(schema.properties).toEqual({
    mode: { type: "string", enum: ["create", "delete"] },
    name: { type: "string" },
    target: { oneOf: [{ type: "string" }, { type: "null" }] },
    id: { type: "string" },
  });
  expect(schema.required).toEqual(["mode"]);
  expect(schema).not.toHaveProperty("oneOf");
  expect(schema).not.toHaveProperty("additionalProperties");

  expect(flatten(attachment)).toEqual({ type: "object", properties: attachment.properties });
});

test("allOf keeps every requirement and conflicting union fields stay a union", () => {
  expect(
    flatten({
      allOf: [
        { properties: { a: { type: "string" } }, required: ["a"] },
        { anyOf: [{ properties: { b: { type: "string" } }, required: ["b"] }, { properties: { b: { type: "number" } }, required: ["b"] }] },
      ],
    })
  ).toEqual({
    type: "object",
    properties: { a: { type: "string" }, b: { anyOf: [{ type: "string" }, { type: "number" }] } },
    required: ["a", "b"],
  });
});

test("self-referencing and ordinary schemas are safe", () => {
  const loop = { oneOf: [{ $ref: "#" }, { properties: { a: { type: "string" } } }] };
  expect(flatten(loop).properties.a).toEqual({ type: "string" });
  const plain = { type: "object", properties: { a: { anyOf: [{ type: "string" }, { type: "null" }] } }, required: ["a"] };
  expect(flatten(plain)).toEqual(plain);
});

test("the OpenAI to Claude translator also emits a flat schema", () => {
  const body = openaiToClaudeRequest(
    "claude-sonnet-5-5",
    { messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "t", parameters: attachment } }] } as any,
    false
  ) as any;
  expect(body.tools[0].input_schema).toEqual({ type: "object", properties: attachment.properties });
});
