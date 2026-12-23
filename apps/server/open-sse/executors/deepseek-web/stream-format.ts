/** Text clean-up and search citation formatting for DeepSeek web replies. */

export interface DeepSeekSearchResult {
  cite_index?: number;
  title?: string;
  url?: string;
}

const STATUS_MARKER = /FINISHED/g;
const LEADING_SEARCH_MARKER = /^(?:web_search|search)\s*/i;
const CITATION_MARKER = /\[citation:(\d+)\]/g;

const isSilentSearch = (model: string) =>
  model.toLowerCase().includes("search-silent");

export function isThinkingModel(model: string): boolean {
  return /r1|think|reason/i.test(model);
}

export function isSearchModel(model: string): boolean {
  return /search|fold/i.test(model);
}

/**
 * @param atStart whether `text` opens the message; search markers are only stripped there, so
 * that a later streamed piece beginning with the word "search" survives.
 */
export function cleanDeepSeekToken(text: string, atStart = true): string {
  const cleaned = text.replace(STATUS_MARKER, "");
  return atStart ? cleaned.replace(LEADING_SEARCH_MARKER, "") : cleaned;
}

export function formatStreamContent(
  raw: string,
  model: string,
  atStart = true,
): string {
  const text = cleanDeepSeekToken(raw, atStart);
  if (!isSearchModel(model)) return text;
  return text.replace(CITATION_MARKER, isSilentSearch(model) ? "" : "[$1]");
}

export function appendSearchCitations(
  searchResults: DeepSeekSearchResult[],
  model: string,
): string {
  if (isSilentSearch(model)) return "";
  return searchResults
    .filter((result) => result.cite_index)
    .sort((a, b) => a.cite_index! - b.cite_index!)
    .map((result) => `[${result.cite_index}]: [${result.title}](${result.url})`)
    .join("\n");
}
