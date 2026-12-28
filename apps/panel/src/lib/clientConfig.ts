import type { CatalogOption } from "../components/ModelPicker.tsx";

// Quote values for POSIX shells; never interpolate user text into executable syntax.
export const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\"'\"'") + "'";

export function normalizeRouterBase(value: string): string {
  const input = value.trim();
  if (/[\x00-\x20\x7f]/.test(input)) throw new Error("Base URL must not contain whitespace or controls.");
  const invalid = "Use an HTTP(S) base URL without credentials, query, or fragment.";
  let url: URL;
  try { url = new URL(input); } catch { throw new Error(invalid); }
  if (!/^https?:\/\/[^/]/i.test(input) || url.username || url.password || /[?#\\]/.test(input)) throw new Error(invalid);
  return url.href.replace(/\/+$/, "").replace(/\/v1$/, "").replace(/\/+$/, "");
}

export type DesktopPicker = { mode: "discover" } | { mode: "pin"; additional: string };
export type PickerDraft = { mode: DesktopPicker["mode"]; additional: string };

export function isChatModel(row: CatalogOption): boolean {
  return (!row.type || row.type === "chat") && (!row.supported_endpoints?.length ||
    row.supported_endpoints.some(e => e === "chat" || e === "responses"));
}

export function gatewayRoot(base: string, client: "Claude Desktop" | "Antigravity") {
  const root = normalizeRouterBase(base);
  const url = new URL(root);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "[::1]" &&
      !/^127\.\d+\.\d+\.\d+$/.test(url.hostname)) {
    throw new Error(`${client} requires HTTPS outside loopback.`);
  }
  return root;
}

// Keep IDs case-sensitive and ordered. Manual IDs can belong to another router.
export function pinnedModels(model: string, picker: DesktopPicker, catalog: CatalogOption[], client: "Claude Desktop" | "Antigravity") {
  if (picker.mode === "discover") return [];
  const ids = [...new Set([model.trim(), ...picker.additional.split(/\r?\n/).map(s => s.trim()).filter(Boolean)])];
  if (ids.some(id => !id || /[,\x00-\x1f\x7f]/.test(id))) {
    throw new Error("Use one model ID per line, without commas or control characters.");
  }
  const known = new Set(catalog.map(row => row.id));
  const chat = new Set(catalog.filter(isChatModel).map(row => row.id));
  if (ids.some(id => known.has(id) && !chat.has(id))) throw new Error(`Select a chat model for ${client}.`);
  return ids;
}
