import type { CatalogOption } from "../components/ModelPicker.tsx";
import type { Recipe } from "../components/tools/RecipeViewer.tsx";
import { gatewayRoot, pinnedModels, shellQuote, type DesktopPicker } from "./clientConfig.ts";

export type ClaudeCredential = "static" | "keyring";
export const claudeDesktopHeaders = { "X-Styx-Client": "claude-desktop" } as const;

// Desktop 20.3155.2 removes non-Claude IDs even from explicit lists. Check
// the model segment, not a provider prefix such as claude/<unrelated-id>.
export function isClaudeRoute(id: string) {
  return !/[,\s\x00-\x1f\x7f]/.test(id) && /(?:^|[./_-])claude-[a-z0-9][^/]*$/i.test(id);
}

// Claude Desktop imports a flat 3P profile. It obtains the actual credential
// from the app's form or a helper, never from the panel's downloaded file.
export function claudeDesktopSnippets(
  base: string, model: string, picker: DesktopPicker, catalog: CatalogOption[], credential: ClaudeCredential,
): Recipe[] {
  const root = gatewayRoot(base, "Claude Desktop");
  const ids = pinnedModels(model, picker, catalog, "Claude Desktop");
  if (ids.some(id => !isClaudeRoute(id))) {
    throw new Error("Use full Claude model IDs. Desktop filters out other models, even in a pinned list.");
  }

  // Keep keyring entries separate even for gateways mounted on the same host.
  // Desktop rejects percent signs and double quotes in helper arguments.
  const keyring = credential === "keyring";
  if (keyring && (root.length > 1024 || /[%"]/.test(root))) {
    throw new Error("Claude cannot pass this URL to a helper. Use a static API key.");
  }
  const attributes = ["application", "styx-claude-desktop", "gateway", root];
  const profile = {
    inferenceProvider: "gateway",
    inferenceGatewayBaseUrl: root,
    inferenceGatewayAuthScheme: "bearer",
    inferenceCustomHeaders: claudeDesktopHeaders,
    ...(keyring ? {
      inferenceCredentialKind: "helper-script",
      inferenceCredentialHelper: "/usr/bin/secret-tool",
      inferenceCredentialHelperArgs: ["lookup", ...attributes],
    } : {
      inferenceCredentialKind: "static",
      inferenceGatewayApiKey: "YOUR_STYX_KEY",
    }),
    modelDiscoveryEnabled: picker.mode === "discover",
    ...(ids.length ? { inferenceModels: ids.map(name => ({ name })) } : {}),
  };
  const file = "styx-claude-desktop.json";
  const recipes: Recipe[] = [{
    title: "Claude Desktop gateway profile", tab: "Gateway JSON", file, download: file,
    body: JSON.stringify(profile, null, 2),
  }];
  if (keyring) recipes.push({
    title: "Store the key in the Linux keyring", tab: "Store key", file: "bash / zsh",
    body: `/usr/bin/secret-tool store --label='StyxRouter · Claude Desktop' ${attributes.map(shellQuote).join(" ")}`,
  });
  return recipes;
}
