import type { DanmakuComment } from "@plugscape/sdk";
import { signedPost } from "../client.ts";
import {
  COMMENT_LIST_HOST,
  DANMAKU_MAX_COMMENTS,
  DANMAKU_MAX_WINDOWS,
  DANMAKU_WINDOW_COUNT,
  DANMAKU_WINDOW_MS,
  VERSION_CODE,
  VERSION_NAME,
} from "../consts.ts";
import { throwApiError } from "../http.ts";
import { errorText, logWarn } from "../logger.ts";
import {
  asArray,
  asRecord,
  firstString,
  isRecord,
  stringValue,
} from "../mappers.ts";

export interface DanmuWindow {
  comments: DanmakuComment[];
  hasMore: boolean;
  cursor: string;
  nextMs: number;
}

function hasMoreValue(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

/**
 * 解析评论列表的一窗响应。源脚本把 offset_time 四舍五入到百分之一秒；
 * SDK 用毫秒时间轴，因此最终时间保留 10ms 粒度。
 */
export function parseDanmuList(json: unknown): DanmuWindow {
  const empty: DanmuWindow = {
    comments: [],
    hasMore: false,
    cursor: "",
    nextMs: 0,
  };
  if (!isRecord(json)) return empty;

  const code = json.code;
  if (code !== undefined && code !== 0 && code !== "0") {
    throwApiError("hgmj 弹幕", code, json.message);
  }
  const data = asRecord(json.data);
  const info = asRecord(data.common_list_info);
  const rows = asArray(data.data_list);

  const comments: DanmakuComment[] = [];
  for (const rawRow of rows) {
    const row = asRecord(rawRow);
    const c = isRecord(row.comment) ? row.comment : row;
    const common = asRecord(c.common);
    const content = asRecord(common.content);
    const text = firstString(content.text, common.text, c.text)
      .replace(/\r\n/g, " ")
      .replace(/\n/g, " ")
      .trim();
    if (!text) continue;
    const expand = asRecord(c.expand);
    let offsetMs = Number.parseInt(stringValue(expand.offset_time), 10);
    if (Number.isNaN(offsetMs) || offsetMs < 0) offsetMs = 0;
    const timeMs = Math.round(offsetMs / 10) * 10;
    comments.push({ timeMs, color: 0xffffff, text });
  }

  const nextRaw = asRecord(data.extra).next_query_danmaku_list_time;
  const nextMs =
    nextRaw === undefined || nextRaw === null
      ? 0
      : Number.parseInt(stringValue(nextRaw), 10) || 0;
  return {
    comments,
    hasMore: hasMoreValue(info.has_more),
    cursor: firstString(info.cursor),
    nextMs,
  };
}

/** 请求一个评论时间窗；参数与源脚本 fetchDanmuWindow 一致。 */
export async function fetchDanmuWindow(
  vid: string,
  bookId: string,
  endMs: number,
  cursorStr: string,
): Promise<DanmuWindow> {
  const bodyObj = {
    comment_source: 601,
    server_channel: 1000,
    group_id: String(vid),
    group_type: 30,
    comment_type: 20,
    sort: 1,
    business_param: {
      book_id: String(bookId || "0"),
      start_offset_time: cursorStr ? endMs || 0 : 0,
      playlet_item_duration: 0,
      need_danmaku_guide_type: [1, 3, 4, 2],
    },
    count: DANMAKU_WINDOW_COUNT,
    cursor: cursorStr || "",
    aid: 8662,
    compliance_status: 0,
  };
  const json = await signedPost(
    `${COMMENT_LIST_HOST}/novel/commentapi/comment/list/${encodeURIComponent(String(vid))}/v1/`,
    {
      version_code: VERSION_CODE,
      version_name: VERSION_NAME,
      manifest_version_code: VERSION_CODE,
      update_version_code: VERSION_CODE,
      pv_player: VERSION_CODE,
    },
    JSON.stringify(bodyObj),
    "hgmj 弹幕",
    {
      "comment-source": "601",
      "server-channel": "1000",
    },
  );
  return parseDanmuList(json);
}

/**
 * 最多 16 个窗口、400 条弹幕。后续窗口失败时保留已取得的条目；
 * 一条都还没有时抛出错误，让宿主能展示失败并提供重试。
 */
export async function fetchAllDanmaku(
  vid: string,
  bookId: string,
): Promise<DanmakuComment[]> {
  const all: DanmakuComment[] = [];
  const seen = new Set<string>();
  let cursor = "";
  let startMs = 0;
  let endMs = DANMAKU_WINDOW_MS;

  for (let window = 0; window < DANMAKU_MAX_WINDOWS; window++) {
    if (all.length >= DANMAKU_MAX_COMMENTS) break;
    let parsed: DanmuWindow;
    try {
      parsed = await fetchDanmuWindow(vid, bookId, endMs, cursor);
    } catch (error) {
      if (all.length === 0) throw error;
      logWarn("hgmj 弹幕窗口获取失败，保留已获取部分", {
        window: window + 1,
        error: errorText(error),
      });
      break;
    }

    for (const item of parsed.comments) {
      const key = `${item.timeMs}|${item.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push({
        ...item,
        id: `hgmj-${vid}-${item.timeMs}-${item.text}`,
      });
      if (all.length >= DANMAKU_MAX_COMMENTS) break;
    }
    if (all.length >= DANMAKU_MAX_COMMENTS) break;
    if (!parsed.hasMore || !parsed.cursor) break;

    cursor = parsed.cursor;
    if (parsed.nextMs && parsed.nextMs > startMs) {
      startMs = parsed.nextMs;
      endMs = startMs + DANMAKU_WINDOW_MS;
      continue;
    }
    try {
      const cursorObj = asRecord(JSON.parse(cursor));
      startMs =
        Number.parseInt(stringValue(cursorObj.start_offset_time), 10) ||
        endMs + 1;
      endMs =
        Number.parseInt(stringValue(cursorObj.end_offset_time), 10) ||
        startMs + DANMAKU_WINDOW_MS;
    } catch {
      startMs = endMs + 1;
      endMs = startMs + DANMAKU_WINDOW_MS;
    }
  }
  all.sort((a, b) => a.timeMs - b.timeMs);
  return all;
}
