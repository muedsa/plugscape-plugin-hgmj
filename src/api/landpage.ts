import type { MediaSummary } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { signedPost } from "../client.ts";
import { LAND_PAGE_SIZE, LANDPAGE_URL } from "../consts.ts";
import { isApiSuccessCode, throwApiError } from "../http.ts";
import {
  asArray,
  asRecord,
  firstString,
  isRecord,
  toSummaries,
} from "../mappers.ts";

export interface LandpageFilterOption {
  n: string;
  v: string;
}

export interface LandpageFilter {
  key: string;
  name: string;
  value: LandpageFilterOption[];
}

export interface LandpageResult {
  items: MediaSummary[];
  selectors: LandpageFilter[] | null;
}

export function landpageBody(
  genre: string,
  dims: Record<string, string>,
  page: number,
  needSelector: boolean,
  sort: string,
): string {
  const offset = Math.max(0, (page - 1) * LAND_PAGE_SIZE);
  const selectItems: Record<string, string[]> = {};
  if (genre) selectItems.genre = [genre];
  for (const key of Object.keys(dims)) {
    if (key === "genre") continue;
    const value = dims[key];
    if (value !== undefined && value !== null && String(value) !== "") {
      selectItems[key] = [String(value)];
    }
  }
  if (!selectItems.sort) selectItems.sort = [sort || "hot_score"];
  return JSON.stringify({
    filter_ids: "",
    req_scene: "default",
    offset,
    need_selector_panel: Boolean(needSelector),
    limit: LAND_PAGE_SIZE,
    select_items: selectItems,
    session_id: "",
    req_type: needSelector ? "default" : "only_content",
    client_req_type: 3,
  });
}

function findContentArray(data: Record<string, unknown>): unknown[] {
  const directKeys = [
    "video_data",
    "video_list",
    "recommend_list",
    "list",
    "content_list",
    "item_list",
  ];
  let candidate: unknown;
  for (const key of directKeys) {
    if (data[key]) {
      candidate = data[key];
      break;
    }
  }
  if (!Array.isArray(candidate) && isRecord(data.content)) {
    const content = data.content;
    for (const key of directKeys) {
      if (content[key]) {
        candidate = content[key];
        break;
      }
    }
  }
  if (Array.isArray(candidate)) return candidate;

  for (const value of Object.values(data)) {
    if (!Array.isArray(value) || value.length === 0) continue;
    const first = value[0];
    if (
      isRecord(first) &&
      (first.series_id ||
        first.title ||
        first.cover ||
        first.video_data ||
        first.book_id)
    ) {
      return value;
    }
  }
  return [];
}

export function parseLandpageItems(json: unknown): MediaSummary[] {
  const root = asRecord(json);
  const data = isRecord(root.data) ? root.data : root;
  return toSummaries(findContentArray(data));
}

export function parseLandpageSelectors(json: unknown): LandpageFilter[] | null {
  const root = asRecord(json);
  const data = isRecord(root.data) ? root.data : root;
  const content = isRecord(data.content) ? data.content : {};
  const rows = asArray(data.selector_rows ?? content.selector_rows);
  const filters: LandpageFilter[] = [];
  for (const rawRow of rows) {
    const row = asRecord(rawRow);
    const key = firstString(row.type).trim();
    const name = firstString(row.row_name, row.name, key).trim() || "筛选";
    if (!key) continue;
    const value: LandpageFilterOption[] = [{ n: "全部", v: "" }];
    for (const rawItem of asArray(row.items)) {
      const item = asRecord(rawItem);
      const id = firstString(item.selector_item_id, item.id).trim();
      const label = firstString(item.show_name, item.name, id).trim();
      if (id) value.push({ n: label || id, v: id });
    }
    if (value.length > 1) filters.push({ key, name, value });
  }
  return filters.length > 0 ? filters : null;
}

export async function fetchLandpage(
  genre: string,
  dims: Record<string, string>,
  page: number,
  needSelector: boolean,
  sort: string,
): Promise<LandpageResult> {
  const body = landpageBody(genre, dims, page, needSelector, sort);
  const json = await signedPost(LANDPAGE_URL, {}, body, "漫剧目录");
  if (!isRecord(json)) {
    throw new SourceError("PARSE", "漫剧目录返回格式无效");
  }
  const code = json.code;
  if (!isApiSuccessCode(code)) {
    throwApiError("漫剧目录", code, json.message ?? json.msg);
  }
  return {
    items: parseLandpageItems(json),
    selectors: needSelector ? parseLandpageSelectors(json) : null,
  };
}
