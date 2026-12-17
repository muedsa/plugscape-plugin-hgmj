import { crypto, SourceError } from "@plugscape/sdk";
import { SPADE_CONSTANTS } from "./consts.ts";
import {
  asRecord,
  firstString,
  isRecord,
  type JsonObject,
  stringValue,
} from "./mappers.ts";
import {
  asciiOf,
  b64dec,
  hex,
  popcount,
  unhex,
} from "./protocol/primitives.ts";

export interface QualityMedia {
  definition: number;
  name: string;
  url: string;
  key: string;
  standard: boolean;
}

export interface ResolvedMedia {
  url: string;
  key: string;
  definition: number;
  qualities: QualityMedia[];
}

interface ResolvedItem {
  url: string;
  key: string;
  definition: number;
}

const HTTP_URL = /^https?:\/\//;

/** 递归收集视频条目；数组会被展开，带媒体字段的对象才视为条目。 */
export function listValues(value: unknown): JsonObject[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    let out: JsonObject[] = [];
    for (const item of value) out = out.concat(listValues(item));
    return out;
  }
  if (!isRecord(value)) return [];
  if (
    value.main_url ||
    value.backup_url ||
    value.backup_url_1 ||
    value.play_addr ||
    value.spade_a ||
    value.encrypt_info
  ) {
    return [value];
  }
  let acc: JsonObject[] = [];
  for (const nested of Object.values(value)) {
    if (nested && typeof nested === "object") {
      acc = acc.concat(listValues(nested));
    }
  }
  return acc;
}

export function videoListOf(value: unknown): JsonObject[] {
  if (!isRecord(value)) return [];
  if (value.video_list) return listValues(value.video_list);
  if (value.dynamic_video_list) return listValues(value.dynamic_video_list);
  if (value.dynamic_video && typeof value.dynamic_video === "object") {
    return videoListOf(value.dynamic_video);
  }
  if (isRecord(value.video_info) && value.video_info.data) {
    return videoListOf(value.video_info.data);
  }
  if (value.data && typeof value.data === "object") {
    return videoListOf(value.data);
  }
  return [];
}

export function definitionOf(item: JsonObject): number {
  const meta = asRecord(item.video_meta);
  const raw = firstString(
    item.quality_desc,
    meta.quality_desc,
    item.definition_desc,
    meta.definition_desc,
    item.definition,
    meta.definition,
    item.quality_type,
    meta.quality_type,
  );
  const matched = /\b(2160|1080|720|540|480|360|240)\b/i.exec(raw);
  if (matched) return Number.parseInt(matched[1], 10);
  const pairs: Array<[unknown, unknown]> = [
    [item.vwidth, item.vheight],
    [item.width, item.height],
    [meta.vwidth, meta.vheight],
    [meta.width, meta.height],
  ];
  for (const [widthRaw, heightRaw] of pairs) {
    const width = Number.parseInt(stringValue(widthRaw), 10) || 0;
    const height = Number.parseInt(stringValue(heightRaw), 10) || 0;
    if (width > 0 && height > 0) return Math.min(width, height);
  }
  const any = /\d{3,4}/.exec(raw);
  return any ? Number.parseInt(any[0], 10) : 0;
}

export function isStandardCodec(item: JsonObject): boolean {
  const meta = asRecord(item.video_meta);
  const tag = `${firstString(item.codec_type, meta.codec_type)}|${firstString(item.gear_des_key)}`;
  if (/bytevc2|bytevc3|\bbvc2\b|\bbvc3\b/i.test(tag)) return false;
  if (/2:(bytevc2|bytevc3|bvc2|bvc3)/i.test(tag)) return false;
  if (/h264|h265|hvc1|avc1|hev1|bytevc1|\bbvc1\b/i.test(tag)) return true;
  if (/2:(h264|h265|hvc1|avc1|hev1|bytevc1)/i.test(tag)) return true;
  return tag === "|";
}

export function codecRankOf(item: JsonObject): number {
  const meta = asRecord(item.video_meta);
  const codec = firstString(item.codec_type, meta.codec_type).toLowerCase();
  if (codec === "h264" || codec === "avc" || codec === "avc1") return 0;
  if (
    codec === "hevc" ||
    codec === "h265" ||
    codec === "hvc1" ||
    codec === "hev1" ||
    codec === "bytevc1"
  ) {
    return 1;
  }
  if (codec === "bytevc2") return 2;
  const gear = firstString(item.gear_des_key);
  if (/2:(h264|avc1)/i.test(gear)) return 0;
  if (/2:(h265|hvc1|hev1|bytevc1)/i.test(gear)) return 1;
  if (/2:(bytevc2|bvc2)/i.test(gear)) return 2;
  if (isStandardCodec(item)) return 1;
  return 3;
}

/** 保留源脚本的编码优先策略：H.264 优先，其次 HEVC。 */
export function selectQuality(items: readonly JsonObject[]): JsonObject | null {
  let best: JsonObject | null = null;
  let bestRank = 99;
  let bestDef = -1;
  let bestAny: JsonObject | null = null;
  let bestAnyDef = -1;
  for (const item of items) {
    const definition = definitionOf(item) || 0;
    const rank = codecRankOf(item);
    if (definition > bestAnyDef) {
      bestAny = item;
      bestAnyDef = definition;
    }
    if (rank >= 3) continue;
    if (rank > 1 && bestRank <= 1) continue;
    if (rank < bestRank || (rank === bestRank && definition > bestDef)) {
      best = item;
      bestRank = rank;
      bestDef = definition;
    }
  }
  return best || bestAny;
}

export function mediaUrl(item: JsonObject): string {
  return firstString(
    item.main_url,
    item.backup_url,
    item.backup_url_1,
    item.play_addr,
    item.url,
  ).trim();
}

export function spadeOf(item: JsonObject): string {
  return firstString(item.spade_a, asRecord(item.encrypt_info).spade_a).trim();
}

export function keySeedOf(model: unknown): string {
  if (!isRecord(model)) return "";
  if (model.key_seed) return String(model.key_seed);
  for (const key of ["dynamic_video", "video_info", "data"]) {
    const nested = keySeedOf(model[key]);
    if (nested) return nested;
  }
  return "";
}

/**
 * `spade_a` 中携带的密钥材料。算法来自源脚本，纯字节变换，不访问网络。
 */
export function deriveContentKey(spadeB64: string): string {
  const raw = b64dec(spadeB64);
  if (raw.length < 3) {
    throw new SourceError("PARSE", "spade_a 太短");
  }
  let length = raw.length - (raw[0] ^ raw[1] ^ raw[2]) + 47;
  if (length <= 0 || 1 + length > raw.length) length = raw.length - 1;
  if (length < 33) {
    throw new SourceError("PARSE", "spade_a 长度异常");
  }
  const value = raw.slice(1, 1 + length);
  let va = 85;
  let vb = 246;
  for (let i = 0; i < length; i++) {
    const previous = i & 1 ? va : vb;
    if (i & 1) va = value[i];
    else vb = value[i];
    value[i] = (-21 - popcount(i) + (previous ^ value[i])) & 0xff;
  }
  const key = asciiOf(value.slice(1, 33)).toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(key)) {
    throw new SourceError("PARSE", "spade_a 密钥材料无效");
  }
  return key;
}

/** spade_a 的 URL 密文由宿主原生 SHA-512 与 AES-CBC 解开。 */
export async function decryptSpadeUrl(
  value: string,
  keySeedB64: string,
): Promise<string> {
  const raw = b64dec(value);
  if (raw.length < 20 || raw[0] !== 0xa8 || raw[2] !== 1 || raw[3] !== 0) {
    throw new SourceError("PARSE", "spade URL 头无效");
  }
  const cipherLength = raw.length - 4 - ((raw.length - 4) % 16);
  if (cipherLength <= 0) {
    throw new SourceError("PARSE", "spade URL 密文为空");
  }
  const keySeed = Uint8Array.from(b64dec(keySeedB64));
  const first = hex(Array.from(await crypto.digest("SHA-512", keySeed)));
  const second = hex(
    Array.from(
      await crypto.digest(
        "SHA-512",
        Uint8Array.from(unhex(first + SPADE_CONSTANTS)),
      ),
    ),
  );
  const plaintext = await crypto.decrypt(
    {
      name: "AES-CBC",
      iv: Uint8Array.from(unhex(second.slice(32, 64))),
      padding: "none",
    },
    Uint8Array.from(unhex(second.slice(0, 32))),
    Uint8Array.from(raw.slice(4, 4 + cipherLength)),
  );
  let plain = Array.from(plaintext);
  if (plain.length) {
    const pad = plain[plain.length - 1];
    if (pad >= 1 && pad <= 16 && pad <= plain.length) {
      plain = plain.slice(0, plain.length - pad);
    }
  }
  while (plain.length && plain[plain.length - 1] === 0) plain.pop();
  const url = asciiOf(plain);
  if (!HTTP_URL.test(url)) {
    throw new SourceError("PARSE", "spade URL 解密结果不是地址");
  }
  return url;
}

async function resolveOneItem(
  item: JsonObject,
  model: unknown,
): Promise<ResolvedItem | null> {
  let url = mediaUrl(item);
  const spade = spadeOf(item);
  if (!url || !spade) return null;
  try {
    const seed = keySeedOf(model);
    if (seed && !HTTP_URL.test(url)) url = await decryptSpadeUrl(url, seed);
    if (!HTTP_URL.test(url)) return null;
    return {
      url,
      key: deriveContentKey(spade),
      definition: definitionOf(item) || 0,
    };
  } catch {
    return null;
  }
}

async function listQualities(
  items: readonly JsonObject[],
  model: unknown,
): Promise<QualityMedia[]> {
  const out: QualityMedia[] = [];
  const seen = new Set<number>();
  const seed = keySeedOf(model);
  let ordered = items.filter((item) => isStandardCodec(item));
  if (ordered.length === 0) ordered = items.slice();
  for (const item of ordered) {
    let definition = definitionOf(item);
    if (!definition) {
      const meta = asRecord(item.video_meta);
      const raw = firstString(
        item.quality_type,
        meta.quality_type,
        item.definition_desc,
        meta.definition_desc,
      );
      const match = /\d{3,4}/.exec(raw);
      definition = match ? Number.parseInt(match[0], 10) : 0;
    }
    if (!definition || seen.has(definition)) continue;
    let url = mediaUrl(item);
    const spade = spadeOf(item);
    if (!url || !spade) continue;
    try {
      if (seed && !HTTP_URL.test(url)) {
        url = await decryptSpadeUrl(url, seed);
      }
      if (!HTTP_URL.test(url)) continue;
      out.push({
        definition,
        name: `${definition}P`,
        url,
        key: deriveContentKey(spade),
        standard: isStandardCodec(item),
      });
      seen.add(definition);
    } catch {
      // 单个清晰度失败不阻塞其他清晰度。
    }
  }
  out.sort((a, b) => b.definition - a.definition);
  return out;
}

export async function resolveFromModel(
  model: unknown,
  wantDefinition: number,
): Promise<ResolvedMedia> {
  const items = videoListOf(model);
  if (items.length === 0) {
    throw new SourceError("NOT_FOUND", "播放模型没有可放的清晰度");
  }
  const wanted = Number.parseInt(String(wantDefinition), 10) || 0;
  const hasStandard = items.some((item) => isStandardCodec(item));
  let resolved: ResolvedItem | null = null;
  if (wanted) {
    const candidates: Array<{
      item: JsonObject;
      definition: number;
      distance: number;
    }> = [];
    for (const item of items) {
      const definition = definitionOf(item) || 0;
      if (!definition) continue;
      if (hasStandard && !isStandardCodec(item)) continue;
      candidates.push({
        item,
        definition,
        distance: Math.abs(definition - wanted),
      });
    }
    candidates.sort((a, b) => {
      if (a.distance !== b.distance) return a.distance - b.distance;
      return b.definition - a.definition;
    });
    for (const candidate of candidates) {
      resolved = await resolveOneItem(candidate.item, model);
      if (resolved) break;
    }
  }
  if (!resolved) {
    const picked = selectQuality(items);
    if (!picked) {
      throw new SourceError("NOT_FOUND", "播放模型没有可放的清晰度");
    }
    resolved = await resolveOneItem(picked, model);
    if (!resolved) {
      throw new SourceError("PARSE", "播放地址解密失败");
    }
  }
  const qualities = await listQualities(items, model);
  return {
    url: resolved.url,
    key: resolved.key,
    definition: resolved.definition,
    qualities,
  };
}
