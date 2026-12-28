// Quote values for POSIX shells; never interpolate user text into executable syntax.
export const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\"'\"'") + "'";

export function normalizeRouterBase(value: string): string {
  const input = value.trim();
  if (/[\x00-\x20\x7f]/.test(input)) throw new Error("Base URL must not contain whitespace or controls.");
  const url = new URL(input);
  if (!/^https?:\/\//i.test(input) || url.username || url.password || /[?#\\]/.test(input)) {
    throw new Error("Use an HTTP(S) base URL without credentials, query, or fragment.");
  }
  return url.href.replace(/\/+$/, "").replace(/\/v1$/, "").replace(/\/+$/, "");
}
