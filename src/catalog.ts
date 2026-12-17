import {
  type CatalogConfig,
  type CatalogGroup,
  type CatalogPage,
  SourceError,
} from "@plugscape/sdk";
import {
  fetchLandpage,
  type LandpageFilter,
  type LandpageResult,
} from "./api/landpage.ts";
import { cached } from "./cache.ts";
import {
  CATALOG_GENRE,
  LAND_PAGE_CACHE_TTL_MS,
  LAND_PAGE_SIZE,
  SELECTOR_CACHE_TTL_MS,
} from "./consts.ts";
import { errorText, logWarn } from "./logger.ts";
import { stringValue } from "./mappers.ts";

function loadSelectorResponse(): Promise<LandpageResult> {
  return cached(`hgmj:selector:${CATALOG_GENRE}`, SELECTOR_CACHE_TTL_MS, () =>
    fetchLandpage(CATALOG_GENRE, {}, 1, true, "hot_score"),
  );
}

function toCatalogGroup(filter: LandpageFilter): CatalogGroup {
  return {
    key: filter.key,
    title: filter.name || filter.key,
    options: filter.value.map((option) => ({
      label: option.n || option.v,
      value: option.v,
      ...(option.v === "" ? { selected: true } : {}),
    })),
  };
}

/**
 * selector 失败时返回空筛选组，仍可用默认排序浏览目录；失败不会写入缓存，
 * 下一次调用会重试。
 */
export async function catalogConfig(): Promise<CatalogConfig> {
  try {
    const result = await loadSelectorResponse();
    const filters = (result.selectors ?? []).filter(
      (filter) => filter.key !== "genre",
    );
    return { groups: filters.map(toCatalogGroup) };
  } catch (error) {
    logWarn("hgmj 目录筛选项加载失败，退回无筛选目录", {
      error: errorText(error),
    });
    return { groups: [] };
  }
}

function parsePage(cursor: string | undefined): number {
  if (cursor === undefined || cursor === "") return 1;
  if (!/^\d+$/.test(cursor)) {
    throw new SourceError("INVALID_ARGUMENT", "目录分页游标无效");
  }
  const page = Number(cursor);
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new SourceError("INVALID_ARGUMENT", "目录分页游标无效");
  }
  return page;
}

export async function catalog(
  selection: Record<string, string[]>,
  cursor?: string,
): Promise<CatalogPage> {
  const page = parsePage(cursor);
  const dims: Record<string, string> = {};
  for (const key of Object.keys(selection ?? {}).sort()) {
    if (key === "genre") continue;
    const values = selection?.[key];
    if (!Array.isArray(values)) continue;
    for (const raw of values) {
      const value = stringValue(raw).trim();
      if (value !== "") {
        dims[key] = value;
        break;
      }
    }
  }
  const result = await cached(
    `hgmj:landpage:${CATALOG_GENRE}:${page}:${JSON.stringify(dims)}`,
    LAND_PAGE_CACHE_TTL_MS,
    () => fetchLandpage(CATALOG_GENRE, dims, page, false, "hot_score"),
  );
  return {
    items: result.items,
    next: result.items.length >= LAND_PAGE_SIZE ? String(page + 1) : undefined,
  };
}
