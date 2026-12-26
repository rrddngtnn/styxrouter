export const CODEX_EFFORT_ORDER = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] as const;
export type CodexEffortLevel = (typeof CODEX_EFFORT_ORDER)[number];
export const GPT_5_6_MAX_ALIAS_MODELS = new Set(["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"]);
export const GPT_5_6_ULTRA_ALIAS_MODELS = new Set(["gpt-5.6-sol", "gpt-5.6-terra"]);

const EFFORTS = CODEX_EFFORT_ORDER.join("|");
const EFFORT_SUFFIX = new RegExp(`(?:-(?:${EFFORTS})|\\((?:${EFFORTS})\\))$`, "i");

/** Drops any effort alias, without checking the model's cap. For eligibility and price lookups. */
export function stripCodexEffortSuffix(model: string): string {
  return model.replace(EFFORT_SUFFIX, "");
}

export function splitCodexReasoningSuffix(model: unknown): {
  baseModel: string;
  effort: CodexEffortLevel | null;
} {
  const modelId = typeof model === "string" ? model : "";
  // Tiers above xhigh exist only on models whose cap allows them, for both spellings, so
  // `gpt-5.6-luna-ultra` and real names such as `gpt-5.1-codex-max` stay intact.
  const extended = /^(.+?)(?:-(max|ultra|persistent)|\((max|ultra|persistent)\))$/.exec(modelId);
  if (extended) {
    const baseModel = extended[1];
    const effort = (extended[2] ?? extended[3]) as CodexEffortLevel;
    const cap = Object.hasOwn(CODEX_MAX_EFFORT_BY_MODEL, baseModel)
      ? CODEX_MAX_EFFORT_BY_MODEL[baseModel]
      : "xhigh";
    if (CODEX_EFFORT_ORDER.indexOf(effort) <= CODEX_EFFORT_ORDER.indexOf(cap)) {
      return { baseModel, effort };
    }
  }

  for (const effort of ["none", "low", "medium", "high", "xhigh"] as const) {
    if (modelId.endsWith(`-${effort}`)) {
      return { baseModel: modelId.slice(0, -`-${effort}`.length), effort };
    }
  }
  return { baseModel: modelId, effort: null };
}

/**
 * Maximum reasoning effort allowed per Codex model.
 * Models not listed here retain the legacy xhigh cap.
 * Shared by both CodexExecutor clamping and catalog effort-tier advertisement so
 * the catalog never advertises a tier the executor clamps away.
 */
export const CODEX_MAX_EFFORT_BY_MODEL: Record<string, CodexEffortLevel> = {
  "gpt-6.3-astra": "persistent",
  "gpt-6.2-astra": "ultra",
  "gpt-6-astra": "ultra",
  "gpt-6.1-terra": "ultra",
  "gpt-6.2-sol": "ultra",
  "gpt-6.1-sol": "ultra",
  "gpt-6-sol": "ultra",
  "gpt-6-luna": "max",
  "gpt-reserve": "max",
  "codex-auto-review": "max",
  "gpt-5.6-sol": "ultra",
  "gpt-5.6-terra": "ultra",
  "gpt-5.6-luna": "max",
  "gpt-5.3-codex": "xhigh",
  "gpt-5.1-codex-max": "xhigh",
  "gpt-5-mini": "high",
  "gpt-5.1-mini": "high",
  "gpt-4.1-mini": "high",
};

export function getCodexDefaultEffortTiers(model: string): CodexEffortLevel[] {
  const { baseModel } = splitCodexReasoningSuffix(model);
  const cap: CodexEffortLevel = CODEX_MAX_EFFORT_BY_MODEL[baseModel] ?? "xhigh";
  const maxIdx = CODEX_EFFORT_ORDER.indexOf(cap);
  const startIdx = baseModel === "gpt-6.1-terra" ? 0 : 1;
  return [...CODEX_EFFORT_ORDER.slice(startIdx, maxIdx + 1)];
}

export function filterCodexEffortTiers(
  model: string,
  efforts: readonly string[]
): CodexEffortLevel[] {
  const { baseModel } = splitCodexReasoningSuffix(model);
  const cap: CodexEffortLevel = CODEX_MAX_EFFORT_BY_MODEL[baseModel] ?? "xhigh";
  const maxIdx = CODEX_EFFORT_ORDER.indexOf(cap);
  const allowed = new Set<string>(CODEX_EFFORT_ORDER.slice(0, maxIdx + 1));
  const normalized = new Set<string>();
  for (const effort of efforts) {
    if (typeof effort !== "string") continue;
    const lowered = effort.trim().toLowerCase();
    if (allowed.has(lowered)) normalized.add(lowered);
  }
  return CODEX_EFFORT_ORDER.filter((level) => normalized.has(level));
}

export function isCodexReasoningBaseModel(model: string): boolean {
  if (!model || splitCodexReasoningSuffix(model).effort !== null) return false;
  if (Object.hasOwn(CODEX_MAX_EFFORT_BY_MODEL, model)) return true;
  return /^gpt-(?:5(?:\.\d+)?|6(?:\.\d+)?)(?:-|$)/i.test(model);
}
