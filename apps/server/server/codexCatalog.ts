// Codex CLI reads its model picker from `model_catalog_url`, in its own schema.
// This maps the key-filtered /v1/models listing onto that schema.
import { readFileSync } from "node:fs";

// Unmodified Codex fallback prompt (Apache-2.0, see licenses/README.md). Codex rejects
// a catalog entry without instructions, and uses this text for models it does not know.
const instructions = readFileSync(new URL("./codex/default-instructions.md", import.meta.url), "utf8");

type ListedModel = {
  id: string;
  name?: string;
  type?: string;
  context_length?: number;
  max_input_tokens?: number;
  input_modalities?: string[];
  capabilities?: { effort_tiers?: string[]; fixed_effort?: string };
};

export function toCodexCatalog(models: ListedModel[]) {
  const chat = models.filter((model) => !model.type || model.type === "chat");
  const ids = new Set(chat.map((model) => model.id));
  // Fixed-effort aliases stay usable by name but would duplicate the base model's effort picker.
  const duplicatesBase = ({ id, capabilities }: ListedModel) => {
    if (id.startsWith("no-think/")) return true;
    const suffix = `-${capabilities?.fixed_effort}`;
    return id.endsWith(suffix) && ids.has(id.slice(0, -suffix.length));
  };
  return {
    models: chat
      .map((model, index) => {
        const efforts = model.capabilities?.effort_tiers ?? [];
        const window = model.context_length ?? model.max_input_tokens;
        const modalities = model.input_modalities?.filter((m) => m === "text" || m === "image");
        return {
          slug: model.id,
          display_name: model.name ?? model.id,
          supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })),
          ...(efforts.length
            ? { default_reasoning_level: efforts.includes("medium") ? "medium" : efforts[0] }
            : {}),
          visibility: duplicatesBase(model) ? "hide" : "list",
          supported_in_api: true,
          priority: index + 1,
          shell_type: "default",
          support_verbosity: false,
          truncation_policy: { mode: "tokens", limit: 10000 },
          experimental_supported_tools: [],
          ...(window ? { context_window: window, max_context_window: window } : {}),
          ...(modalities?.length ? { input_modalities: modalities } : {}),
          base_instructions: instructions,
        };
      }),
  };
}
