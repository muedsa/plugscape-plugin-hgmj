import type { SearchOptions, SearchResult } from "@plugscape/sdk";
import { fetchSearchPage } from "./api/search.ts";
import { SEARCH_MAX_KEYWORD_LENGTH, SEARCH_MAX_PAGE } from "./consts.ts";

export async function search(
  query: string,
  options?: SearchOptions,
): Promise<SearchResult> {
  const keyword = String(query ?? "")
    .trim()
    .slice(0, SEARCH_MAX_KEYWORD_LENGTH);
  if (!keyword) return { items: [] };
  const requested = Number(options?.page ?? 1);
  const page = Number.isFinite(requested)
    ? Math.min(SEARCH_MAX_PAGE, Math.max(1, Math.trunc(requested)))
    : 1;
  return fetchSearchPage(keyword, page);
}
