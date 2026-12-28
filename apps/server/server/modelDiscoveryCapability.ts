import { REGISTRY } from "../open-sse/config/providers/index.ts";
import { SPECIALTY_PROVIDERS } from "./specialty.ts";
import { getProviderNodeById } from "../src/lib/db/providers.ts";

export type ModelDiscoveryCapability = "supported" | "may-refresh-credentials" | "unsupported";

// Capability of the existing account sync adapters, not entitlement or credential health.
const BUILTIN_ADAPTERS = new Map<string, { auth: string; refresh: boolean }>([
  ["codex", { auth: "oauth", refresh: true }],
  ["claude", { auth: "oauth", refresh: true }],
  ["augment-api", { auth: "apikey", refresh: false }],
  ["opencode", { auth: "apikey", refresh: false }],
  ["opencode-zen", { auth: "apikey", refresh: false }],
]);

const CUSTOM_NODE_DISCOVERY_TYPES = new Set(["openai-compatible", "anthropic-compatible"]);

export function builtinChatCatalog(provider: string) {
  const entry = Object.hasOwn(REGISTRY, provider) ? REGISTRY[provider] : undefined;
  if (entry?.id !== provider || entry.accountModelDiscovery !== "openai-chat" ||
      entry.authType !== "apikey" || entry.authHeader !== "bearer" || !entry.modelsUrl) return null;
  const url = new URL(entry.modelsUrl);
  return { id: provider, type: "openai-compatible", apiType: "chat", baseUrl: url.origin, modelsPath: url.pathname };
}

export function isKnownBuiltinProviderId(provider: string): boolean {
  return (
    (Object.hasOwn(REGISTRY, provider) &&
      (REGISTRY as Record<string, { id?: string }>)[provider]?.id === provider) ||
    (Object.hasOwn(SPECIALTY_PROVIDERS, provider) && SPECIALTY_PROVIDERS[provider]?.id === provider)
  );
}

export async function resolveModelDiscoveryCapability(
  provider: string
): Promise<ModelDiscoveryCapability> {
  const adapter = BUILTIN_ADAPTERS.get(provider);
  if (adapter) return adapter.refresh ? "may-refresh-credentials" : "supported";
  if (builtinChatCatalog(provider)) return "supported";
  if (isKnownBuiltinProviderId(provider)) return "unsupported";
  const node = (await getProviderNodeById(provider)) as { type?: unknown } | null;
  if (node && typeof node.type === "string" && CUSTOM_NODE_DISCOVERY_TYPES.has(node.type)) {
    return "supported";
  }
  return "unsupported";
}

export function isPanelModelDiscoveryEligible(
  provider: string,
  auth: string | undefined,
  active: boolean,
  metadata?: unknown,
  customNodeTypesById?: ReadonlyMap<string, string>
): boolean {
  if (!active) return false;
  const normalizedAuth = auth === "api_key" ? "apikey" : auth;
  if (builtinChatCatalog(provider)) return normalizedAuth === "apikey";
  const adapter = BUILTIN_ADAPTERS.get(provider);
  if (adapter) {
    if (adapter.auth !== normalizedAuth) return false;
    const record =
      metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)
        : null;
    // Do not expose the legacy custom-gateway destination override in the new UI.
    if (
      (provider === "opencode" || provider === "opencode-zen") &&
      (record?.baseUrl || record?.modelsUrl)
    ) {
      return false;
    }
    return true;
  }
  const nodeType = customNodeTypesById?.get(provider);
  if (nodeType && CUSTOM_NODE_DISCOVERY_TYPES.has(nodeType)) {
    return normalizedAuth === "apikey";
  }
  return false;
}
