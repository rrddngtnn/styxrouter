

export function isThinkingModel(model: string): boolean { throw new Error("REWRITE"); }

export function isSearchModel(model: string): boolean { throw new Error("REWRITE"); }

export function cleanDeepSeekToken(text: string): string { throw new Error("REWRITE"); }

export function formatStreamContent(raw: string, model: string): string { throw new Error("REWRITE"); }

export interface DeepSeekSearchResult {
  cite_index?: number;
  title?: string;
  url?: string;
}

export function appendSearchCitations(
  searchResults: DeepSeekSearchResult[],
  model: string
): string { throw new Error("REWRITE"); }
