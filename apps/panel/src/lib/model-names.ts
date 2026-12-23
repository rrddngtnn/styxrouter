// One naming rule for every panel view. Full names come from the server (see docs/contributing/model-naming-contract.md).

/** `Claude Opus 5.6 (Claude)` -> `Claude Opus 5.6`, for views already scoped to one provider. */
export const withoutProvider = (name: string) => name.replace(/\s+\([^()]*(?:\([^()]*\))?[^()]*\)$/, "");

/** `low – max` for a model's selectable efforts; `—` when it has none. Expects ascending tiers. */
export function effortRange(tiers: readonly string[] | null | undefined): string {
  const list = (tiers ?? []).filter((tier) => tier !== "none");
  if (!list.length) return "—";
  return list.length === 1 ? list[0]! : `${list[0]} – ${list[list.length - 1]}`;
}

const VERSION = /\d+(?:\.\d+)*/;

/** Sort by family, then newest version first. */
export function compareModelNames(a: string, b: string): number {
  const family = (name: string) => withoutProvider(name).replace(VERSION, "").replace(/\s+/g, " ").trim();
  const version = (name: string) => withoutProvider(name).match(VERSION)?.[0] ?? "";
  return family(a).localeCompare(family(b))
    || version(b).localeCompare(version(a), "en", { numeric: true })
    || a.localeCompare(b, "en", { numeric: true });
}
