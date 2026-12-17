import {
  type DanmakuDescriptor,
  type Episode,
  type MediaDetail,
  SourceError,
} from "@plugscape/sdk";
import { extractVidsFromDetail, fetchDetailData } from "./api/detail.ts";
import { cached } from "./cache.ts";
import { DETAIL_CACHE_TTL_MS } from "./consts.ts";
import { extractCard } from "./mappers.ts";

const STATIC_DANMAKU: DanmakuDescriptor = { type: "custom", static: true };

export async function getDetail(rawId: string): Promise<MediaDetail> {
  const seriesId = String(rawId ?? "").trim();
  if (!/^\d{5,30}$/.test(seriesId)) {
    throw new SourceError("INVALID_ARGUMENT", "作品 ID 无效");
  }
  const data = await cached(
    `hgmj:detail:${seriesId}`,
    DETAIL_CACHE_TTL_MS,
    () => fetchDetailData(seriesId),
  );
  const card = extractCard({ ...data, series_id: seriesId });
  const vids = extractVidsFromDetail(data);
  const episodes: Episode[] = vids.map((vid, index) => ({
    id: `${seriesId}:${vid}`,
    title: `第${index + 1}集`,
    index: index + 1,
    extras: { seriesId, vid },
    canonicalEpisodeId: `${seriesId}:${index + 1}`,
    danmaku: STATIC_DANMAKU,
  }));
  return {
    id: seriesId,
    title: card?.title ?? `剧集${seriesId.slice(-6)}`,
    ...(card?.coverUrl ? { cover: { url: card.coverUrl } } : {}),
    ...(card?.desc ? { description: card.desc } : {}),
    ...(card ? { status: card.remarks } : {}),
    tags: ["漫剧", "短剧"],
    ...(episodes.length > 0 ? { episodes } : {}),
  };
}
