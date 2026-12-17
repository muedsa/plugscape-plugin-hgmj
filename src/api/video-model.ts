import { compression, SourceError } from "@plugscape/sdk";
import {
  DEVICE_BRAND,
  MEDIA_UA,
  PLAY_VIDEO_API,
  PLAY_VIDEO_LEGACY_HOSTS,
  PLAYBACK_UA,
  PLAYBACK_VERSION_CODE,
  PLAYBACK_VERSION_NAME,
  REQUEST_TIMEOUT_MS,
} from "../consts.ts";
import { freshPlaybackIdentity, type PlaybackDevice } from "../device.ts";
import { fetchText, parseJsonText, type TextResponse } from "../http.ts";
import { asRecord, isRecord, type JsonObject } from "../mappers.ts";
import { playerRealHeaders } from "../protocol/argus.ts";
import { bytesOf, hex, md5Bytes } from "../protocol/primitives.ts";
import { branchOfQuery, encodeParam } from "../protocol/requests.ts";
import { protocolProcess, randomInt } from "../protocol/runtime.ts";
import {
  branchOfQueryV5,
  heliosV5,
  medusaV5,
  type V5Random,
} from "../protocol/signing.ts";
import {
  V5_CHANNEL,
  V5_HOST,
  V5_OS_VERSION,
  V5_PATHS,
  V5_PLAYER_UA,
  V5_VERSION_CODE,
  V5_VERSION_NAME,
} from "../protocol/v5-data.ts";

export interface ModelAttempt {
  model?: JsonObject;
  error?: string;
}

export function buildVideoModelPayload(vid: string): string {
  return JSON.stringify({
    video_id: String(vid),
    biz_param: {
      device_level: 4,
      video_platform: 1024,
      need_all_video_definition: true,
      use_os_player: false,
      use_server_dns: false,
      disable_digg_stat: false,
      need_mp4_align: false,
    },
    source: 4,
  });
}

export function buildPreloadPayload(vid: string): string {
  return `{"biz_param":{"detail_page_version":0,"device_level":2,"disable_digg_stat":false,"disable_video_relate_book":false,"need_all_video_definition":true,"need_mp4_align":false,"use_os_player":false,"use_server_dns":false,"video_platform":1024},"mixed_video_id_map":{"1004":["${String(vid)}"]},"dr_scene":"preload"}`;
}

export function buildPlayPayload(vid: string): string {
  return JSON.stringify({
    biz_param: {
      detail_page_version: 0,
      device_level: 1,
      disable_digg_stat: false,
      need_all_video_definition: true,
      need_mp4_align: false,
      use_os_player: false,
      use_server_dns: false,
      video_platform: 1024,
    },
    mixed_video_id_map: { 1004: [String(vid)] },
  });
}

/** 从 v5/legacy 响应中拆出 video_model；兼容 JSON 字符串与 data[vid]。 */
export function extractVideoModel(
  json: unknown,
  vid: string,
): JsonObject | null {
  if (!isRecord(json)) return null;
  const rawData = json.data;
  if (!rawData || typeof rawData !== "object") return null;
  const data = rawData as Record<string, unknown>;
  let entry: unknown = data[vid];
  if (!entry) {
    for (const value of Object.values(data)) {
      if (value && typeof value === "object") {
        entry = Array.isArray(value) ? value[0] : value;
        break;
      }
    }
  }
  let model =
    isRecord(entry) && entry.video_model !== undefined
      ? entry.video_model
      : data.video_model !== undefined
        ? data.video_model
        : entry;
  if (typeof model === "string") {
    try {
      model = JSON.parse(model);
    } catch {
      return null;
    }
  }
  if (!model || typeof model !== "object") return null;
  return model as JsonObject;
}

async function tryParseVideoModel(
  response: TextResponse,
  vid: string,
  tag: string,
): Promise<ModelAttempt> {
  if (response.status < 200 || response.status >= 300) {
    return { error: `HTTP ${response.status} @${tag}` };
  }
  const raw = response.text;
  if (!raw || raw.trim().length === 0) {
    return { error: `空响应 @${tag}` };
  }
  let json: unknown;
  try {
    json = await parseJsonText(raw, "取流模型");
  } catch {
    return { error: `非 JSON @${tag}` };
  }
  if (!isRecord(json)) return { error: `非 JSON 对象 @${tag}` };
  const code = json.code !== undefined ? json.code : json.Code;
  if (code !== undefined && code !== 0 && code !== "0") {
    return { error: `code=${String(code)} @${tag}` };
  }
  const model = extractVideoModel(json, String(vid));
  if (!model) return { error: `video_model 为空 @${tag}` };
  return { model };
}

/** v5 请求：路径、gzip body、x-helios/x-medusa 都使用 v5 专属变体。 */
export async function buildV5ModelRequest(
  vid: string,
  identity: PlaybackDevice,
  nowMs: number,
  path: string,
): Promise<{
  url: string;
  body: number[];
  headers: Record<string, string>;
  khronos: number;
}> {
  // 源快照用 includes("video_model")，误把两个 multi_video_model 路径也选了
  // 完整 model body，实测两条兜底路径返回 code=100001；按路径语义改用
  // buildPreloadPayload 后两条都能返回 model。
  const isVideoModelPath = path === V5_PATHS[0];
  const bodyStr = isVideoModelPath
    ? buildVideoModelPayload(vid)
    : buildPreloadPayload(vid);
  const compressed = await compression.compress(
    "gzip",
    Uint8Array.from(bytesOf(bodyStr)),
  );
  const bodyBytes = Array.from(compressed);
  const bodyMd5 = md5Bytes(bodyBytes);
  const khronos = Math.floor(nowMs / 1000);
  const fixed: Array<[string, string]> = [
    ["aid", "8662"],
    ["app_name", "novelread"],
    ["version_code", V5_VERSION_CODE],
    ["version_name", V5_VERSION_NAME],
    ["update_version_code", V5_VERSION_CODE],
    ["manifest_version_code", V5_VERSION_CODE],
    ["os", "android"],
    ["ssmix", "a"],
    ["channel", V5_CHANNEL],
    ["device_platform", "android"],
    ["device_type", "25053RT47C"],
    ["device_brand", DEVICE_BRAND],
    ["os_version", V5_OS_VERSION],
    ["os_api", "36"],
    ["ac", "wifi"],
    ["language", "zh"],
    ["host_abi", "arm64-v8a"],
    ["iid", String(identity.iid)],
    ["cdid", String(identity.cdid || "")],
    ["device_id", String(identity.deviceId)],
  ];
  let query = "";
  let found = false;
  for (let n = 0; n < 1024; n++) {
    const ticket = nowMs + n;
    const parts: string[] = [];
    for (const [key, value] of fixed) {
      parts.push(`${encodeParam(key)}=${encodeParam(value)}`);
    }
    parts.push(`_rticket=${ticket}`);
    query = parts.join("&");
    if (branchOfQueryV5(query, bodyBytes, khronos) === 0) {
      found = true;
      break;
    }
  }
  if (!found) {
    throw new SourceError("UNKNOWN", "无法生成 v5 播放签名");
  }
  const random: V5Random = {
    nowMs,
    protoRand: randomInt(0, 0xffffffff),
    hashRand: randomInt(0, 0xffffffff),
    xmRand: randomInt(0, 0xffffffff),
    heliosRand: randomInt(1, 0xffffffff),
    launchTime: randomInt(100, 120),
    pid: randomInt(10001, 12000),
    nonce: protocolProcess.processNonce,
    started: protocolProcess.processStarted,
  };
  const who = {
    device_id: identity.deviceId,
    iid: identity.iid,
    cdid: identity.cdid,
    device_brand: DEVICE_BRAND,
    device_type: "25053RT47C",
    os_version: V5_OS_VERSION,
    channel: V5_CHANNEL,
    version_name: V5_VERSION_NAME,
  };
  const headers: Record<string, string> = {
    "User-Agent": V5_PLAYER_UA,
    Accept: "application/json",
    "x-khronos": String(khronos),
    "x-helios": heliosV5(khronos, random.heliosRand),
    "x-medusa": medusaV5(query, bodyBytes, khronos, who, random),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Encoding": "gzip",
    "x-ss-stub": hex(bodyMd5).toUpperCase(),
  };
  return {
    url: `${V5_HOST}${path || V5_PATHS[0]}?${query}`,
    body: bodyBytes,
    headers,
    khronos,
  };
}

async function fetchVideoModelPreload(vid: string): Promise<ModelAttempt> {
  let lastError: string | undefined;
  for (const path of V5_PATHS) {
    try {
      const identity = await freshPlaybackIdentity();
      const request = await buildV5ModelRequest(
        vid,
        identity,
        Date.now(),
        path,
      );
      const response = await fetchText(
        request.url,
        {
          method: "POST",
          headers: request.headers,
          body: Uint8Array.from(request.body),
          timeoutMs: REQUEST_TIMEOUT_MS,
        },
        "v5 取流模型",
      );
      const parsed = await tryParseVideoModel(response, vid, `v5:${path}`);
      if (parsed.model) return parsed;
      lastError = parsed.error || lastError;
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : "v5 取流模型请求失败";
    }
  }
  return { error: lastError || "空响应" };
}

/** legacy 播放模型请求；使用真实 Argus/Ladon 与设备 Cookie。 */
export async function buildPlaybackSignedRequest(
  vid: string,
  identity: PlaybackDevice,
  urlBase: string,
): Promise<{ url: string; body: string; headers: Record<string, string> }> {
  const body = buildPlayPayload(vid);
  const bodyBytes = bytesOf(body);
  const base = urlBase || PLAY_VIDEO_API;
  const khronos = Math.floor(Date.now() / 1000);
  const ticketBase = Date.now();
  const fixed: Array<[string, string]> = [
    ["iid", String(identity.iid)],
    ["device_id", String(identity.deviceId)],
    ["ac", "wifi"],
    ["channel", "update_64"],
    ["aid", "8662"],
    ["app_name", "novelread"],
    ["version_code", PLAYBACK_VERSION_CODE],
    ["version_name", PLAYBACK_VERSION_NAME],
    ["device_platform", "android"],
    ["os", "android"],
    ["ssmix", "a"],
    ["device_type", "25053RT47C"],
    ["device_brand", DEVICE_BRAND],
    ["language", "zh"],
    ["os_api", "36"],
    ["os_version", "16"],
    ["manifest_version_code", PLAYBACK_VERSION_CODE],
    ["resolution", "1280*2772"],
    ["dpi", "520"],
    ["update_version_code", PLAYBACK_VERSION_CODE],
    ["host_abi", "arm64-v8a"],
    ["dragon_device_type", "phone"],
    ["pv_player", PLAYBACK_VERSION_CODE],
    ["compliance_status", "0"],
    ["need_personal_recommend", "1"],
    ["player_so_load", "1"],
    ["is_android_pad_screen", "0"],
    ["cdid", identity.cdid || ""],
  ];
  let query = "";
  let requestTicket = ticketBase;
  let found = false;
  for (let n = 0; n < 128; n++) {
    requestTicket = ticketBase + n;
    const parts: string[] = [];
    for (const [key, value] of fixed) {
      parts.push(`${encodeParam(key)}=${encodeParam(value)}`);
    }
    parts.push(`_rticket=${encodeParam(String(requestTicket))}`);
    query = parts.join("&");
    if (branchOfQuery(query, body, khronos) === 0) {
      found = true;
      break;
    }
  }
  if (!found) {
    throw new SourceError("UNKNOWN", "无法生成播放请求签名");
  }
  const real = await playerRealHeaders(
    query,
    bodyBytes,
    khronos,
    requestTicket,
  );
  const headers: Record<string, string> = {
    "User-Agent": PLAYBACK_UA,
    Accept: "application/json; charset=utf-8,application/x-protobuf",
    "Content-Type": "application/json; charset=UTF-8",
    "x-xs-from-web": "0",
    "sdk-version": "2",
    ...real,
  };
  if (identity.cookie) headers.Cookie = identity.cookie;
  return {
    url: `${base}${base.includes("?") ? "&" : "?"}${query}`,
    body,
    headers,
  };
}

async function fetchVideoModelLegacy(vid: string): Promise<ModelAttempt> {
  let lastError: string | undefined;
  for (const host of PLAY_VIDEO_LEGACY_HOSTS) {
    try {
      const identity = await freshPlaybackIdentity();
      const request = await buildPlaybackSignedRequest(vid, identity, host);
      const response = await fetchText(
        request.url,
        {
          method: "POST",
          headers: request.headers,
          body: request.body,
          timeoutMs: REQUEST_TIMEOUT_MS,
        },
        "legacy 取流模型",
      );
      const parsed = await tryParseVideoModel(response, vid, `legacy:${host}`);
      if (parsed.model) return parsed;
      lastError = parsed.error || lastError;
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : "legacy 取流模型请求失败";
    }
  }
  return { error: lastError || "未知" };
}

export async function fetchVideoModel(vid: string): Promise<JsonObject> {
  if (!/^\d+$/.test(String(vid))) {
    throw new SourceError("INVALID_ARGUMENT", "vid 无效");
  }
  const v5 = await fetchVideoModelPreload(vid);
  if (v5.model) return v5.model;
  const legacy = await fetchVideoModelLegacy(vid);
  if (legacy.model) return legacy.model;
  throw new SourceError(
    "NETWORK",
    `播放模型获取失败：${v5.error || "未知"} / 旧路径：${legacy.error || "未知"}`,
  );
}

/** 模型没有视频条目时，源脚本最后尝试模型里的 fallback_api。 */
export async function fetchViaFallbackApi(
  model: unknown,
): Promise<JsonObject | null> {
  if (!isRecord(model) || !model.fallback_api) return null;
  const fallback = model.fallback_api;
  let url = "";
  if (typeof fallback === "string") url = fallback;
  else if (isRecord(fallback)) {
    const candidate = fallback.url || fallback.api || fallback.fallback_url;
    if (typeof candidate === "string") url = candidate;
  }
  if (!/^https?:\/\//.test(url)) return null;
  try {
    const response = await fetchText(
      url,
      {
        method: "GET",
        headers: { "User-Agent": MEDIA_UA },
        timeoutMs: 15_000,
      },
      "播放模型兜底地址",
    );
    if (response.status < 200 || response.status >= 300) return null;
    const json = await parseJsonText(response.text, "播放模型兜底地址");
    const root = asRecord(json);
    const info =
      (isRecord(root.video_info) && root.video_info.data) || root.data || root;
    if (!isRecord(info)) return null;
    if (!info.video_list && !info.video_model) return null;
    if (typeof info.video_model === "string") {
      try {
        const parsed: unknown = JSON.parse(info.video_model);
        if (isRecord(parsed)) return parsed;
      } catch {
        return null;
      }
    }
    return info;
  } catch {
    return null;
  }
}
