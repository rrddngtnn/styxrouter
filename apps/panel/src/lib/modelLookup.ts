// /api/providers omits aliases. Mirror registry and catalogProviderMaps fallback prefixes.
const aliases = new Map(Object.entries({
  ag: "antigravity", agy: "antigravity", cc: "claude", cl: "cline", cu: "cursor",
  cx: "codex", gh: "github", kc: "kilocode", kmc: "kimi-coding", kr: "kiro",
  xao: "xai-oauth", freepik: "magnific", ali: "alibaba", cbcn: "codebuddy-cn",
  bcp: "bailian-coding-plan", pql: "promptql", zc: "zcode", cbai: "codebuddy-intl",
  "cgpt-codex": "chatgpt-web-codex", oc: "opencode", if: "qoder", mc: "muse-code",
  lma: "lmarena", qwc: "qwen-cloud", aug: "auggie", cinf: "cheaperinference", cxa: "codex-app-server",
}));

export function modelLookup(names: ReadonlyMap<string, string>, nodes: { id: string; prefix: string | null }[] = []) {
  const prefixes = new Map(nodes.map(n => [n.id, n.prefix || n.id]));
  for (const { prefix } of nodes) if (prefix) prefixes.set(prefix, prefix);
  const canonical = (id: string) => prefixes.get(id) ?? aliases.get(id) ?? id;
  return (id: string, provider?: string) => {
    if (!id) return undefined;
    const slash = id.indexOf("/");
    const prefix = slash < 0 ? null : canonical(id.slice(0, slash));
    if (!provider) return names.get(id) ?? (prefix ? names.get(prefix + id.slice(slash)) : undefined);
    const owner = canonical(provider);
    // A local ID can itself contain slashes; never borrow a different provider's name.
    return names.get(`${owner}/${id}`) ?? (prefix === owner ? names.get(owner + id.slice(slash)) : undefined);
  };
}
