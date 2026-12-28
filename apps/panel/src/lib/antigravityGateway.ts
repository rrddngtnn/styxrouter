import { normalizeRouterBase, shellQuote } from "./clientConfig.ts";
import type { CatalogOption } from "../components/ModelPicker.tsx";

// Both Antigravity clients use the same gateway and key-scoped chat catalog.
export type GatewayPicker = { mode: "discover" } | { mode: "pin"; additional: string };
export type GatewayClient = "antigravity-desktop" | "antigravity-cli";

export const launcherNames = {
  "antigravity-desktop": "styx-antigravity.sh",
  "antigravity-cli": "styx-agy.sh",
} as const;

export function isChatModel(row: CatalogOption): boolean {
  return (!row.type || row.type === "chat") && (!row.supported_endpoints?.length ||
    row.supported_endpoints.some(e => e === "chat" || e === "responses"));
}

function modelEntry(modelId: string) {
  // Only assign a vendor where the route identifies it. In particular, a
  // combo or an aggregator is not necessarily an OpenAI model on this wire.
  const prefix = modelId.includes("/") ? modelId.split("/", 1)[0] : undefined;
  const provider = prefix === "codex" || prefix === "openai" ? "openai"
    : prefix === "claude" || prefix === "anthropic" ? "anthropic"
    : prefix === "gemini" || prefix === "google" ? "google" : undefined;
  return { modelId, provider };
}

export function gatewaySnippets(client: GatewayClient, base: string, model: string, picker: GatewayPicker, catalog: CatalogOption[] = []) {
  const root = normalizeRouterBase(base);
  const url = new URL(root);
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)))) {
    throw new Error("Antigravity requires HTTPS outside loopback.");
  }
  const ids = picker.mode === "pin"
    ? [...new Set([model.trim(), ...picker.additional.split(/\r?\n/).map(s => s.trim()).filter(Boolean)])]
    : [];
  if (ids.some(id => !id || /[,\x00-\x1f\x7f]/.test(id))) {
    throw new Error("Use one model ID per line, without commas or control characters.");
  }
  // The panel catalog is advisory: manual IDs can belong to another router.
  if (ids.length && catalog.length) {
    const known = new Set(catalog.map(row => row.id));
    const chat = new Set(catalog.filter(isChatModel).map(row => row.id));
    if (ids.some(id => known.has(id) && !chat.has(id))) throw new Error("Select a chat model for Antigravity.");
  }
  // Environment settings affect only this invocation. Admin policy wins over
  // them, so never send a Styx key through an existing machine-wide profile.
  const launch = [
    "#!/usr/bin/env bash",
    "set +x",
    "set -eu",
    "if [[ -e /etc/antigravity/admin_settings.json || -L /etc/antigravity/admin_settings.json ]]; then",
    "  echo 'Antigravity has managed settings. Check the gateway with your administrator.' >&2",
    "  exit 1",
    "fi",
    "if [[ -z ${STYX_API_KEY:-} ]]; then",
    "  IFS= read -rs -p 'StyxRouter API key: ' STYX_API_KEY",
    "  echo >&2",
    "fi",
    `export AGY_LLM_GATEWAY_URL=${shellQuote(root)}`,
    "export AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai",
    `export AGY_LLM_GATEWAY_HEADERS='X-Styx-Client: ${client}'`,
    ids.length ? `export AGY_LLM_GATEWAY_MODELS=${shellQuote(ids.join(","))}` : "unset AGY_LLM_GATEWAY_MODELS",
    'export AGY_LLM_GATEWAY_API_KEY="${STYX_API_KEY:?Missing StyxRouter API key}"',
    "unset STYX_API_KEY",
    // Use an embedded CLI server so a running session cannot supply a different gateway.
    ...(client === "antigravity-cli" ? ['exec agy --no-server "$@"'] : [
      "if [[ -x /opt/Antigravity/antigravity-app ]]; then",
      '  exec /opt/Antigravity/antigravity-app "$@"',
      "fi",
      'exec antigravity-app "$@"',
    ]),
    "",
  ].join("\n");
  const settings = {
    gateway: {
      enabled: true, url: root, wireProtocol: "openai",
      customHeaders: { "X-Styx-Client": client },
    },
    ...(ids.length ? { models: { defaultModelId: ids[0], list: ids.map(modelEntry) } } : {}),
  };
  return [
    { title: "Linux launcher", tab: "Launcher", file: launcherNames[client], download: launcherNames[client], body: launch },
    { title: "Managed gateway settings", tab: "Managed JSON", file: "/etc/antigravity/admin_settings.json", body: JSON.stringify(settings, null, 2) },
  ];
}
