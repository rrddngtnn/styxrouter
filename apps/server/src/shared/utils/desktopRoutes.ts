// Shared by the panel and gateway. The prefix names the client, not a model
// family. Keep the original ID visible, with no inferred capabilities or tier.
// `:` is outside the combo name alphabet, so a literal combo cannot be
// interpreted as an encoded model even if its name ends in valid hex.
const prefix = "styx-claude-desktop-v1:";
const maxBytes = 512;
const encoder = new TextEncoder();

export function isClaudeRoute(id: string): boolean {
  return !id.startsWith("styx-claude-desktop-") && !/[,\s\x00-\x1f\x7f]/.test(id) && /(?:^|[./_-])claude-[a-z0-9][^/]*$/i.test(id);
}

function valid(id: string): boolean {
  return !!id && id.length <= maxBytes && id === id.trim() && !/[,\x00-\x1f\x7f-\x9f\p{Cs}]/u.test(id) && !id.startsWith(prefix);
}

// Hex keeps routing IDs case-stable across clients, including nested paths,
// aliases, and named combos. No shared alias table or catalog lookup required.
export function desktopModelEntry(id: string): { name: string; labelOverride?: string } {
  if (!valid(id)) throw new Error("Invalid Desktop routing ID.");
  if (isClaudeRoute(id)) return { name: id };
  const bytes = encoder.encode(id);
  if (bytes.length > maxBytes) throw new Error("Invalid Desktop routing ID.");
  return { name: prefix + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""), labelOverride: id };
}

// A wire name is user input, never proof of authorization. Restore exactly
// once, before policy, quota, routing, or accounting sees the request.
export function restoreDesktopModel(request: Request, body: Record<string, unknown>): boolean {
  const name = body.model;
  if (typeof name !== "string" || !name.startsWith(prefix) || request.headers.get("x-styx-client") !== "claude-desktop") return true;
  const hex = name.slice(prefix.length);
  if (!hex || hex.length > maxBytes * 2 || hex.length % 2 || /[^0-9a-f]/.test(hex)) return false;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  try {
    const id = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!valid(id) || isClaudeRoute(id)) return false;
    body.model = id;
    return true;
  } catch {
    return false;
  }
}
