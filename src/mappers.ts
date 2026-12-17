import type { MediaSummary } from "@plugscape/sdk";

export type JsonObject = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function stringValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return String(value);
  return "";
}

/** 模拟 JS `||` 串联：跳过空串、0、false、null、undefined。 */
export function firstString(...values: unknown[]): string {
  for (const value of values) {
    const text = stringValue(value);
    if (text) return text;
  }
  return "";
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g,
    (whole, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
    },
  );
}

export function stripMarkup(value: unknown): string {
  const text = stringValue(value);
  if (!text) return "";
  return decodeEntities(text.replace(/<[^>]*>/g, "")).trim();
}

export function cleanTitle(value: unknown): string {
  return stripMarkup(value).replace(/\s+/g, " ").trim();
}

export function coverOf(value: unknown): string {
  const raw =
    typeof value === "string" || typeof value === "number"
      ? stringValue(value)
      : isRecord(value)
        ? firstString(
            value.url,
            value.cover,
            value.thumb_url,
            value.thumb,
            value.uri,
          )
        : "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(
      trimmed.startsWith("//") ? `https:${trimmed}` : trimmed,
    );
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    if (url.protocol === "http:") url.protocol = "https:";
    return url.href;
  } catch {
    return "";
  }
}

function firstCover(...values: unknown[]): string {
  for (const value of values) {
    const cover = coverOf(value);
    if (cover) return cover;
  }
  return "";
}

export interface ExtractedCard {
  id: string;
  title: string;
  coverUrl: string;
  remarks: string;
  desc: string;
  pending: boolean;
}

/**
 * 对应源脚本的 `toItem`，同时兼容 `video_data` 为数组或对象的形式。
 * 保留「待上线」角标与简介后缀的既有规则。
 */
export function extractCard(raw: unknown): ExtractedCard | null {
  const source = asRecord(raw);
  let videoData = source;
  const nested = source.video_data;
  if (Array.isArray(nested)) {
    if (nested.length > 0 && isRecord(nested[0])) videoData = nested[0];
  } else if (isRecord(nested)) {
    videoData = nested;
  }

  const id = firstString(
    videoData.series_id,
    source.series_id,
    source.seriesId,
    source.book_id,
    source.search_result_id,
    source.id,
    source.keyword,
  ).trim();
  if (!id || id === "undefined" || id === "null") return null;

  const countRaw =
    videoData.episode_cnt != null ? videoData.episode_cnt : source.episode_cnt;
  const count = Number.parseInt(stringValue(countRaw), 10);
  const episodeCount = Number.isFinite(count) ? count : 0;
  let pending = !countRaw && countRaw !== 0 ? true : episodeCount <= 0;
  if (countRaw === 0 || countRaw === "0") pending = true;

  const rawName = firstString(
    videoData.series_title,
    videoData.title,
    videoData.series_name,
    source.series_title,
    source.title,
    source.name,
    source.cell_name,
  ).trim();
  const title = cleanTitle(rawName) || `剧集${id.slice(-6)}`;

  let remarks = firstString(
    videoData.episode_right_text,
    source.episode_right_text,
    source.heatText,
    videoData.heatText,
  ).trim();
  if (!remarks) {
    remarks = pending ? "待上线" : `全${episodeCount}集`;
  } else if (pending && !remarks.includes("待上线")) {
    remarks = `${remarks} · 待上线`;
  }

  let desc = stripMarkup(
    firstString(
      videoData.series_intro,
      videoData.video_desc,
      videoData.item_desc,
      source.series_intro,
      source.description,
      source.video_desc,
    ),
  );
  if (pending && !desc.includes("待上线")) {
    desc = desc ? `${desc}（待上线）` : "待上线";
  }

  return {
    id,
    title,
    coverUrl: firstCover(
      videoData.series_cover,
      videoData.cover,
      videoData.cover_url,
      source.series_cover,
      source.cover,
      source.cover_url,
    ),
    remarks,
    desc,
    pending,
  };
}

export function toSummary(card: ExtractedCard): MediaSummary {
  return {
    id: card.id,
    title: card.title,
    subtitle: "漫剧",
    badge: card.remarks || undefined,
    ...(card.coverUrl ? { cover: { url: card.coverUrl } } : {}),
  };
}

export function toSummaries(rows: readonly unknown[]): MediaSummary[] {
  const out: MediaSummary[] = [];
  for (const row of rows) {
    const card = extractCard(row);
    if (card) out.push(toSummary(card));
  }
  return out;
}
