// Match stored provider IDs, not arbitrary model names or custom node prefixes.
export function isRetiredProvider(id: unknown): boolean {
  return id === "9router" || id === "nr";
}
