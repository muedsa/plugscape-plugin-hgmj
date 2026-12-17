import type { MediaSummary, SearchResult } from "@plugscape/sdk";
import { SourceError, storage } from "@plugscape/sdk";
import {
  REQUEST_TIMEOUT_MS,
  SEARCH_COUNT,
  SEARCH_CURSOR_LIMIT,
  SEARCH_CURSOR_PREFIX,
  SEARCH_CURSOR_TTL_MS,
  SEARCH_TAB_TYPE,
  SEARCH_TAB_URL,
  SEARCH_UA,
  SEARCH_VERSION_CODE,
  SEARCH_VERSION_NAME,
} from "../consts.ts";
import {
  clearPlaybackDevice,
  deviceIds,
  registerPlaybackDevice,
} from "../device.ts";
import {
  ensureHttpOk,
  fetchText,
  isApiSuccessCode,
  parseJsonText,
  throwApiError,
} from "../http.ts";
import { logWarn } from "../logger.ts";
import {
  asArray,
  asRecord,
  coverOf,
  extractCard,
  firstString,
  isRecord,
  type JsonObject,
  stringValue,
  toSummary,
} from "../mappers.ts";
import { b64enc, be32, le32, zeros } from "../protocol/primitives.ts";
import {
  branchOfQuery,
  commonParams,
  type DeviceIds,
  urlEncode,
} from "../protocol/requests.ts";
import {
  createRequestRandom,
  type RequestRandom,
} from "../protocol/runtime.ts";
import { genMedusa, gorgon, helios } from "../protocol/signing.ts";

interface SearchCursor {
  page: number;
  searchId: string;
  passback: string;
  nextOffset: string;
  expiresAt: number;
}

export interface SearchPayloadCursor {
  searchId: string;
  passback: string;
  nextOffset: string;
  hasMore: boolean;
}

export interface ParsedSearchPayload {
  rows: JsonObject[];
  cursor: SearchPayloadCursor;
}

function firstArrayField(
  source: JsonObject,
  keys: readonly string[],
): unknown[] {
  for (const key of keys) {
    const value = source[key];
    if (value === undefined || value === null || value === "") continue;
    return Array.isArray(value) ? value : [];
  }
  return [];
}

/**
 * 搜索 tab 的响应层级比列表接口更深。保留源脚本对 video_data 双形态、
 * 高亮标题和游标字段的兼容处理。
 */
export function parseAppSearchPayload(json: unknown): ParsedSearchPayload {
  const root = asRecord(json);
  const data = isRecord(root.data) ? root.data : root;
  let tabs = asArray(data.search_tabs || root.search_tabs);
  if (tabs.length === 0) tabs = [data];

  let tab: JsonObject | null = null;
  for (const candidate of tabs) {
    const row = asRecord(candidate);
    if (Number(row.tab_type) === SEARCH_TAB_TYPE) {
      tab = row;
      break;
    }
  }
  if (!tab) {
    return {
      rows: [],
      cursor: {
        searchId: "",
        passback: "",
        nextOffset: "",
        hasMore: false,
      },
    };
  }

  const cells = firstArrayField(tab, [
    "data",
    "search_result",
    "data_list",
    "list",
  ]);
  const seen = new Set<string>();
  const rows: JsonObject[] = [];
  for (const rawCell of cells) {
    const cell = asRecord(rawCell);
    let video: JsonObject | null = null;
    if (Array.isArray(cell.video_data)) {
      for (const candidate of cell.video_data) {
        if (
          isRecord(candidate) &&
          /^\d{1,30}$/.test(
            firstString(candidate.series_id, candidate.series_id_str),
          )
        ) {
          video = candidate;
          break;
        }
      }
    } else if (isRecord(cell.video_data)) {
      video = cell.video_data;
    }

    const seriesId = firstString(
      video?.series_id,
      video?.series_id_str,
      cell.series_id,
      cell.book_id,
    ).trim();
    if (!/^\d{5,30}$/.test(seriesId) || seen.has(seriesId)) continue;
    seen.add(seriesId);

    let title = "";
    const highlight = asRecord(cell.search_high_light);
    if (isRecord(highlight.title)) {
      title = firstString(highlight.title.text);
    }
    if (!title) {
      title = firstString(
        video?.title,
        video?.series_title,
        cell.cell_name,
        cell.title,
      );
    }
    title = title
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!title) continue;

    const cover =
      coverOf(video?.cover) ||
      coverOf(video?.series_cover) ||
      coverOf(cell.cover);
    const count = Number(
      firstString(video?.episode_cnt, video?.episode_count, cell.episode_cnt) ||
        "0",
    );
    const episodeCount = Number.isFinite(count) ? count : 0;
    const intro = firstString(
      video?.series_intro,
      video?.video_desc,
      cell.series_intro,
    );
    rows.push({
      series_id: seriesId,
      series_title: title,
      series_cover: cover,
      series_intro: intro,
      episode_cnt: episodeCount,
      episode_right_text: episodeCount > 0 ? `全${episodeCount}集` : "",
      title,
      cover,
      video_desc: intro,
    });
  }

  const hasMore =
    tab.has_more === true || tab.has_more === 1 || tab.has_more === "1";
  return {
    rows,
    cursor: {
      searchId: firstString(tab.search_id),
      passback: firstString(tab.passback),
      nextOffset:
        tab.next_offset !== undefined && tab.next_offset !== null
          ? String(tab.next_offset)
          : "",
      hasMore,
    },
  };
}

function keywordHash(keyword: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < keyword.length; i++) {
    const code = keyword.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function cursorKey(keyword: string): string {
  return `${SEARCH_CURSOR_PREFIX}${keywordHash(keyword)}`;
}

async function loadSearchCursor(
  keyword: string,
  page: number,
): Promise<SearchCursor | null> {
  const key = cursorKey(keyword);
  try {
    const raw = await storage.get<unknown>(key);
    if (!isRecord(raw)) return null;
    const expiresAt = Number(raw.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      await storage.delete(key);
      return null;
    }
    if (Number(raw.page) !== page) return null;
    return {
      page,
      searchId: stringValue(raw.searchId),
      passback: stringValue(raw.passback),
      nextOffset: stringValue(raw.nextOffset),
      expiresAt,
    };
  } catch {
    return null;
  }
}

async function pruneSearchCursors(): Promise<void> {
  try {
    const keys = (await storage.keys()).filter((key) =>
      key.startsWith(SEARCH_CURSOR_PREFIX),
    );
    if (keys.length <= SEARCH_CURSOR_LIMIT) return;
    const entries = await Promise.all(
      keys.map(async (key) => ({
        key,
        value: await storage.get<unknown>(key),
      })),
    );
    const active: Array<{ key: string; expiresAt: number }> = [];
    for (const entry of entries) {
      const value = entry.value;
      if (!isRecord(value)) {
        await storage.delete(entry.key);
        continue;
      }
      const expiresAt = Number(value.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        await storage.delete(entry.key);
      } else {
        active.push({ key: entry.key, expiresAt });
      }
    }
    active.sort((a, b) => a.expiresAt - b.expiresAt);
    while (active.length > SEARCH_CURSOR_LIMIT) {
      const oldest = active.shift();
      if (oldest) await storage.delete(oldest.key);
    }
  } catch {
    // 缓存清理失败不影响搜索结果。
  }
}

async function saveSearchCursor(
  keyword: string,
  page: number,
  cursor: SearchPayloadCursor,
): Promise<void> {
  const key = cursorKey(keyword);
  try {
    if (!cursor.hasMore) {
      await storage.delete(key);
      return;
    }
    if (!cursor.searchId && !cursor.passback && cursor.nextOffset === "") {
      return;
    }
    const record: SearchCursor = {
      page: page + 1,
      searchId: cursor.searchId,
      passback: cursor.passback,
      nextOffset: cursor.nextOffset,
      expiresAt: Date.now() + SEARCH_CURSOR_TTL_MS,
    };
    await storage.set(key, record);
    await pruneSearchCursors();
  } catch (error) {
    logWarn("hgmj 搜索游标写入失败", {
      stage: "search",
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

async function searchIds(): Promise<DeviceIds> {
  try {
    const device = await registerPlaybackDevice();
    if (device.deviceId && device.deviceId !== "0" && device.iid) {
      return { did: device.deviceId, iid: device.iid };
    }
  } catch (error) {
    logWarn("hgmj 播放设备注册失败，使用通用设备号继续搜索", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
  return deviceIds();
}

function buildSearchHeaders(
  query: string,
  ids: DeviceIds,
  random: RequestRandom,
  khronos: number,
  nowMs: number,
): Record<string, string> {
  const bodyMd5 = zeros(16);
  return {
    "User-Agent": SEARCH_UA,
    Accept: "application/json; charset=utf-8,application/x-protobuf",
    "x-xs-from-web": "0",
    "x-ss-req-ticket": String(nowMs),
    "x-tt-request-tag": "t=0;n=0",
    "sdk-version": "2",
    "passport-sdk-version": "50561",
    "x-vc-bdturing-sdk-version": "3.7.2.cn",
    "x-ladon": b64enc(be32(khronos)),
    "x-khronos": String(khronos),
    "x-argus": b64enc(le32(khronos)),
    "x-gorgon": gorgon(bodyMd5, query, khronos, random.xgRand),
    "x-helios": helios(khronos, random.heliosRand),
    "x-medusa": genMedusa(query, bodyMd5, khronos, ids.did, random),
  };
}

/** 内部搜索页函数：调用方已完成关键词裁剪和页码范围处理。 */
export async function fetchSearchPage(
  keyword: string,
  page: number,
): Promise<SearchResult> {
  const ids = await searchIds();
  const cursor = page > 1 ? await loadSearchCursor(keyword, page) : null;
  let offset = (page - 1) * SEARCH_COUNT;
  if (cursor && cursor.nextOffset !== "") {
    const next = Number.parseInt(cursor.nextOffset, 10);
    if (Number.isFinite(next) && next >= 0) offset = next;
  }

  const baseParams: Record<string, string> = {
    query: keyword,
    count: String(SEARCH_COUNT),
    tab_type: String(SEARCH_TAB_TYPE),
    bookshelf_search_plan: "4",
    use_correct: "true",
    user_is_login: "0",
    offset: String(offset),
  };
  if (cursor?.searchId) baseParams.search_id = cursor.searchId;
  if (cursor?.passback) baseParams.passback = cursor.passback;

  const ticketBase = Date.now();
  const khronos = Math.floor(ticketBase / 1000);
  let query = "";
  let headers: Record<string, string> | null = null;
  for (let n = 0; n < 128; n++) {
    const nowMs = ticketBase + n;
    const random = createRequestRandom(nowMs);
    random.reportTime = Math.floor(nowMs / 1000);
    const params = commonParams(ids, nowMs);
    params.version_code = SEARCH_VERSION_CODE;
    params.version_name = SEARCH_VERSION_NAME;
    params.manifest_version_code = SEARCH_VERSION_CODE;
    params.update_version_code = SEARCH_VERSION_CODE;
    params.pv_player = SEARCH_VERSION_CODE;
    for (const [key, value] of Object.entries(baseParams)) {
      params[key] = value;
    }
    params.ts = String(khronos);
    params._rticket = String(nowMs);
    query = urlEncode(params);
    if (branchOfQuery(query, null, khronos) === 0) {
      headers = buildSearchHeaders(query, ids, random, khronos, nowMs);
      break;
    }
  }
  if (!headers) {
    throw new SourceError("UNKNOWN", "无法生成搜索签名");
  }

  const response = await fetchText(
    `${SEARCH_TAB_URL}?${query}`,
    {
      method: "GET",
      headers,
      timeoutMs: REQUEST_TIMEOUT_MS,
    },
    "搜索",
  );
  ensureHttpOk(response, "搜索");
  const body = response.text;
  if (!body || body.trim().length === 0) {
    await clearPlaybackDevice();
    throw new SourceError("NETWORK", "搜索返回空响应");
  }

  const json = await parseJsonText(body, "搜索");
  if (!isRecord(json)) {
    throw new SourceError("PARSE", "搜索返回格式无效");
  }
  const code =
    json.code !== undefined ? json.code : asRecord(json.BaseResp).StatusCode;
  if (!isApiSuccessCode(code)) {
    throwApiError("搜索", code, json.message ?? json.msg);
  }

  const parsed = parseAppSearchPayload(json);
  await saveSearchCursor(keyword, page, parsed.cursor);
  const items: MediaSummary[] = [];
  for (const row of parsed.rows) {
    const card = extractCard(row);
    if (card) items.push(toSummary(card));
  }
  return { items, hasMore: parsed.cursor.hasMore };
}
