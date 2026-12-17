import {
  type ChannelContent,
  type MediaRow,
  SourceError,
} from "@plugscape/sdk";
import { fetchLandpage } from "./api/landpage.ts";
import { cached } from "./cache.ts";
import {
  CATALOG_GENRE,
  HOME_SECTIONS,
  LAND_PAGE_CACHE_TTL_MS,
} from "./consts.ts";
import { errorText, logWarn } from "./logger.ts";

type HomeSection = (typeof HOME_SECTIONS)[number];

async function loadHomeSection(section: HomeSection) {
  const result = await cached(
    `hgmj:landpage:${CATALOG_GENRE}:${section.sort}:1`,
    LAND_PAGE_CACHE_TTL_MS,
    () => fetchLandpage(CATALOG_GENRE, {}, 1, false, section.sort),
  );
  return result.items;
}

function asSourceError(error: unknown, message: string): SourceError {
  return error instanceof SourceError
    ? error
    : new SourceError("NETWORK", message);
}

/** 两个栏目并行加载，共用请求缓存；一个失败不拖垮另一个。 */
export async function home(): Promise<{ rows: MediaRow[] }> {
  const settled = await Promise.allSettled(
    HOME_SECTIONS.map(async (section) => ({
      section,
      items: await loadHomeSection(section),
    })),
  );
  const rows: MediaRow[] = [];
  let lastError: unknown;
  for (const result of settled) {
    if (result.status === "fulfilled") {
      const { section, items } = result.value;
      if (items.length > 0) {
        rows.push({ id: section.id, title: section.title, items });
      }
    } else {
      lastError = result.reason;
      logWarn("hgmj 首页栏目加载失败", {
        error: errorText(result.reason),
      });
    }
  }
  if (rows.length === 0 && lastError !== undefined) {
    throw asSourceError(lastError, "首页加载失败");
  }
  return { rows };
}

/** 首页两个栏目也作为可订阅渠道暴露。 */
export async function getChannel(channelId: string): Promise<ChannelContent> {
  const section = HOME_SECTIONS.find(
    (candidate) => candidate.channelId === channelId,
  );
  if (!section) {
    throw new SourceError("NOT_FOUND", "未知渠道");
  }
  const items = await loadHomeSection(section);
  return { items };
}
