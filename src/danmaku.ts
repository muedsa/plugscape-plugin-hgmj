import { type DanmakuComment, type Episode, SourceError } from "@plugscape/sdk";
import { fetchAllDanmaku } from "./api/comment.ts";
import { cached } from "./cache.ts";
import { DANMAKU_CACHE_TTL_MS } from "./consts.ts";
import { logInfo } from "./logger.ts";

/**
 * 静态弹幕入口。按剧集 extras 的 seriesId/vid 缓存 5 分钟，并合并并发请求。
 * 首窗失败会抛出 SourceError 让宿主展示失败与重试；后续窗口失败保留已取部分。
 */
export async function getDanmaku(episode: Episode): Promise<DanmakuComment[]> {
  const extras = episode.extras ?? {};
  const vid = String(extras.vid ?? "").trim();
  if (!/^\d+$/.test(vid)) {
    throw new SourceError("INVALID_ARGUMENT", "缺少有效的视频 ID");
  }
  const bookId = String(extras.seriesId ?? "0").trim() || "0";
  return cached(
    `hgmj:danmaku:${bookId}:${vid}`,
    DANMAKU_CACHE_TTL_MS,
    async () => {
      const comments = await fetchAllDanmaku(vid, bookId);
      logInfo("hgmj 弹幕加载完成", {
        comments: comments.length,
      });
      return comments;
    },
  );
}
