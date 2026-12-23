// Side-effect-free message and tool helpers for the OpenAI -> Kiro request translator.

export function parseToolInput(value: unknown) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return {};
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return {};
  }

  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Keywords whose values are data and must pass through untouched. */
const LITERAL_VALUE_KEYWORDS = new Set(["const", "default", "enum", "example", "examples"]);

/** Keywords holding a map from a name to a schema. */
const NAMED_SCHEMA_KEYWORDS = new Set([
  "$defs",
  "definitions",
  "dependentSchemas",
  "patternProperties",
  "properties",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Copy of a tool schema without the constructs Kiro rejects. */
export function normalizeKiroToolSchema(schema: unknown): Record<string, unknown> {
  if (!isPlainObject(schema)) return { type: "object", properties: {} };

  const cleaned: Record<string, unknown> = {};
  for (const [keyword, value] of Object.entries(schema)) {
    if (keyword === "additionalProperties") continue;
    if (keyword === "required" && Array.isArray(value) && value.length === 0) continue;

    if (LITERAL_VALUE_KEYWORDS.has(keyword)) {
      cleaned[keyword] = value;
    } else if (NAMED_SCHEMA_KEYWORDS.has(keyword) && isPlainObject(value)) {
      // Keys here are caller-chosen names, not keywords.
      cleaned[keyword] = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, normalizeKiroToolSchema(child)])
      );
    } else if (Array.isArray(value)) {
      cleaned[keyword] = value.map((item) =>
        isPlainObject(item) ? normalizeKiroToolSchema(item) : item
      );
    } else {
      cleaned[keyword] = isPlainObject(value) ? normalizeKiroToolSchema(value) : value;
    }
  }
  return cleaned;
}

export function serializeToolResultContent(content: unknown): string {
  if (typeof content === "string") {
    return content || "(no output)";
  }
  if (!Array.isArray(content)) {
    if (content !== null && content !== undefined) {
      try {
        return JSON.stringify(content);
      } catch {
        return "(no output)";
      }
    }
    return "(no output)";
  }
  const parts: string[] = [];
  for (const block of content as Array<Record<string, unknown>>) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      if (block.text) parts.push(block.text);
    } else if (block.type === "image" || block.type === "image_url") {
      const src = block.source as Record<string, unknown> | undefined;
      const mediaType = src?.media_type ?? block.media_type ?? "image";
      parts.push(`[image: ${mediaType}]`);
    } else {
      try {
        const str = JSON.stringify(block);
        if (str && str !== "{}") parts.push(str);
      } catch {
        // skip unserializable block
      }
    }
  }
  return parts.join("\n") || "(no output)";
}
