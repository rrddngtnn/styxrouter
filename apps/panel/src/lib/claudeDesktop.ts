import { desktopModelEntry, isClaudeRoute } from "../../../server/src/shared/utils/desktopRoutes.ts";
import type { CatalogOption } from "../components/ModelPicker.tsx";
import type { Recipe } from "../components/tools/RecipeViewer.tsx";
import { gatewayRoot, pinnedModels, shellQuote, type DesktopPicker } from "./clientConfig.ts";

export type ClaudeCredential = "static" | "keyring";
export const claudeDesktopHeaders = { "X-Styx-Client": "claude-desktop" } as const;

// Preserve the former suggestion when a Claude route is still in the chat catalog.
export function claudeDesktopDefaultModel(chatCatalog: CatalogOption[]) {
  const native = chatCatalog.filter(m => isClaudeRoute(m.id));
  return native.find(m => m.owned_by && m.owned_by !== "combo")?.id ?? native[0]?.id ??
    chatCatalog.find(m => m.owned_by && m.owned_by !== "combo")?.id ?? chatCatalog[0]?.id ?? "";
}

export function claudeDesktopModelEntries(model: string, picker: DesktopPicker, catalog: CatalogOption[]) {
  return pinnedModels(model, picker, catalog, "Claude Desktop").map(desktopModelEntry);
}

// Claude Desktop imports a flat 3P profile. It obtains the actual credential
// from the app's form or a helper, never from the panel's downloaded file.
export function claudeDesktopSnippets(
  base: string, model: string, picker: DesktopPicker, catalog: CatalogOption[], credential: ClaudeCredential,
): Recipe[] {
  const root = gatewayRoot(base, "Claude Desktop");
  const entries = claudeDesktopModelEntries(model, picker, catalog);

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
    ...(entries.length ? { inferenceModels: entries } : {}),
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
