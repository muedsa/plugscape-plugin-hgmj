import { SourceError } from "@plugscape/sdk";
import { signedPost } from "../client.ts";
import {
  MULTI_DETAIL_URL,
  MULTI_VIDEO_DETAIL_PATH,
  VIDEO_DETAIL_HOSTS,
  VIDEO_DETAIL_PATH,
} from "../consts.ts";
import { isApiSuccessCode } from "../http.ts";
import {
  firstString,
  isRecord,
  type JsonObject,
  stringValue,
} from "../mappers.ts";

function pickRecord(value: unknown): JsonObject | null {
  return isRecord(value) ? value : null;
}

/**
 * 详情接口在不同 host/body 下返回的层级不同；按源脚本的顺序逐层拆出
 * `video_detail` / `series` 包装，保留外层字段覆盖内层的规则。
 */
export function normalizeDetailPayload(
  json: unknown,
  seriesId: string,
): JsonObject | null {
  if (!isRecord(json)) return null;
  const code = json.code !== undefined ? json.code : json.Code;
  if (!isApiSuccessCode(code)) return null;

  const dataValue = json.data !== undefined ? json.data : json;
  if (!dataValue) return null;

  let data: unknown = dataValue;
  let videoData: JsonObject | null = null;
  if (seriesId && typeof data === "object" && data !== null) {
    const byId = (data as Record<string, unknown>)[seriesId];
    if (isRecord(byId)) {
      videoData = pickRecord(byId.video_data ?? byId.video_detail ?? byId);
    }
  }

  if (!videoData) {
    if (Array.isArray(data) && data.length > 0) {
      let selected: unknown = data[0];
      for (const candidate of data) {
        if (
          isRecord(candidate) &&
          (candidate.video_list ||
            candidate.vid_list ||
            candidate.video_data ||
            candidate.series_title)
        ) {
          selected = candidate;
          break;
        }
      }
      data = selected;
      if (Array.isArray(data)) data = data[0];
    }
    let candidate: unknown;
    if (isRecord(data)) {
      candidate =
        data.video_data || data.series_info || data.video_info || data;
    } else {
      candidate = data;
    }
    if (Array.isArray(candidate)) candidate = candidate[0];
    videoData = pickRecord(candidate);
  }

  if (!videoData) return null;

  if (isRecord(videoData.video_detail)) {
    const merged: JsonObject = { ...videoData.video_detail };
    for (const [key, value] of Object.entries(videoData)) {
      if (key !== "video_detail") merged[key] = value;
    }
    videoData = merged;
  }
  if (isRecord(videoData.series)) {
    const merged: JsonObject = { ...videoData.series };
    for (const [key, value] of Object.entries(videoData)) {
      if (key !== "series") merged[key] = value;
    }
    videoData = merged;
  }
  return videoData;
}

export function extractVidsFromDetail(videoData: JsonObject): string[] {
  const vids: string[] = [];
  const seen = new Set<string>();
  const pushVid = (raw: unknown): void => {
    const vid = String(raw == null ? "" : raw).trim();
    if (!/^\d{5,30}$/.test(vid) || seen.has(vid)) return;
    seen.add(vid);
    vids.push(vid);
  };
  const candidates: unknown[][] = [];
  const addList = (value: unknown): void => {
    if (Array.isArray(value) && value.length > 0) candidates.push(value);
  };

  addList(videoData.video_list);
  addList(videoData.videos);
  addList(videoData.item_list);
  addList(videoData.episode_list);
  addList(videoData.episodes);
  addList(videoData.play_list);
  addList(videoData.content_list);
  addList(videoData.vid_list);
  addList(videoData.video_id_list);
  addList(videoData.vids);

  if (isRecord(videoData.data)) {
    addList(videoData.data.video_list);
    addList(videoData.data.vid_list);
    addList(videoData.data.episode_list);
    addList(videoData.data.item_list);
  }
  if (videoData.video_data) {
    if (Array.isArray(videoData.video_data)) {
      addList(videoData.video_data);
    } else if (isRecord(videoData.video_data)) {
      addList(videoData.video_data.video_list);
      addList(videoData.video_data.vid_list);
    }
  }

  for (const list of candidates) {
    const indexed: Array<{ vid: string; idx: number }> = [];
    const flat = typeof list[0] === "string" || typeof list[0] === "number";
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      let vid = "";
      let index = i + 1;
      if (flat) {
        vid = stringValue(item);
      } else if (isRecord(item)) {
        vid = firstString(
          item.vid,
          item.video_id,
          item.id,
          item.item_id,
          item.episode_id,
        );
        const rawIndex =
          item.vid_index != null
            ? item.vid_index
            : item.index != null
              ? item.index
              : item.episode != null
                ? item.episode
                : item.order != null
                  ? item.order
                  : i + 1;
        index = Number.parseInt(stringValue(rawIndex), 10);
        if (!Number.isFinite(index) || index < 1) index = i + 1;
      }
      if (vid) indexed.push({ vid, idx: index });
    }
    if (indexed.length === 0) continue;
    indexed.sort((a, b) => a.idx - b.idx);
    for (const entry of indexed) pushVid(entry.vid);
    if (vids.length > 0) break;
  }
  return vids;
}

export function isUsefulDetail(videoData: JsonObject | null): boolean {
  if (!videoData) return false;
  if (extractVidsFromDetail(videoData).length > 0) return true;
  const title = firstString(
    videoData.series_title,
    videoData.title,
    videoData.series_name,
    videoData.name,
  );
  const count =
    Number.parseInt(
      stringValue(
        videoData.episode_cnt != null
          ? videoData.episode_cnt
          : videoData.episode_count,
      ),
      10,
    ) || 0;
  if (title && count > 0) return true;
  return Boolean(
    title && (videoData.series_cover || videoData.cover || videoData.cover_url),
  );
}

export function buildDetailBody(seriesId: string, needAll: boolean): string {
  return JSON.stringify({
    series_id: String(seriesId),
    biz_param: {
      detail_page_version: 0,
      disable_digg_stat: false,
      disable_video_relate_book: false,
      need_all_video_definition: Boolean(needAll),
      need_mp4_align: false,
      source: 7,
      use_os_player: false,
      use_server_dns: false,
    },
  });
}

async function fetchDetailOnce(
  urlBase: string,
  seriesId: string,
  body: string,
): Promise<JsonObject | null> {
  const json = await signedPost(
    urlBase,
    { series_id: String(seriesId) },
    body,
    "漫剧详情",
  );
  return normalizeDetailPayload(json, seriesId);
}

/** 按源脚本的优先级遍历 host/body 组合，拿到第一个可用详情即停止。 */
export async function fetchDetailData(
  rawSeriesId: string,
): Promise<JsonObject> {
  const seriesId = String(rawSeriesId ?? "").trim();
  if (!/^\d{5,30}$/.test(seriesId)) {
    throw new SourceError("INVALID_ARGUMENT", "作品 ID 无效");
  }

  const bodies = [
    buildDetailBody(seriesId, true),
    buildDetailBody(seriesId, false),
    JSON.stringify({ series_id: seriesId }),
  ];
  let lastError: unknown;

  for (const host of VIDEO_DETAIL_HOSTS) {
    const base = `${host}${MULTI_VIDEO_DETAIL_PATH}`;
    for (const body of bodies) {
      try {
        const detail = await fetchDetailOnce(base, seriesId, body);
        if (isUsefulDetail(detail)) return detail as JsonObject;
      } catch (error) {
        lastError = error;
      }
    }
  }

  for (const host of VIDEO_DETAIL_HOSTS.slice(0, 2)) {
    const base = `${host}${VIDEO_DETAIL_PATH}`;
    try {
      const detail = await fetchDetailOnce(base, seriesId, bodies[0]);
      if (isUsefulDetail(detail)) return detail as JsonObject;
    } catch (error) {
      lastError = error;
    }
  }

  try {
    const json = await signedPost(
      MULTI_DETAIL_URL,
      { book_id: seriesId },
      "{}",
      "漫剧详情",
    );
    const detail = normalizeDetailPayload(json, seriesId);
    if (isUsefulDetail(detail)) return detail as JsonObject;
  } catch (error) {
    lastError = error;
  }

  if (lastError instanceof SourceError) throw lastError;
  throw new SourceError("NOT_FOUND", "详情获取失败");
}
