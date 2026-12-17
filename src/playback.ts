import {
  type Alternative,
  type ClearKeyDrm,
  type Episode,
  type PlaybackDescriptor,
  SourceError,
} from "@plugscape/sdk";
import { fetchViaFallbackApi, fetchVideoModel } from "./api/video-model.ts";
import { refreshConfig } from "./config.ts";
import { MEDIA_REFERER, MEDIA_UA } from "./consts.ts";
import { logInfo } from "./logger.ts";
import { resolveFromModel, videoListOf } from "./media.ts";

function clearKeyDrm(key: string): ClearKeyDrm {
  return { type: "clearkey", keys: [{ key }] };
}

/**
 * 按源脚本顺序取流：v5 三条路径 → legacy 两个 host → 模型无条目时
 * fallback_api；最终把 spade_a 推导出的内容密钥交给宿主 ClearKey。
 */
export async function resolvePlay(
  episode: Episode,
): Promise<PlaybackDescriptor> {
  const extras = episode.extras ?? {};
  const vid = String(extras.vid ?? "").trim();
  if (!/^\d+$/.test(vid)) {
    throw new SourceError("INVALID_ARGUMENT", "缺少有效的视频 ID");
  }
  const config = await refreshConfig();
  const configured = config.quality;
  const wantDefinition =
    configured === "auto" ? 0 : Number.parseInt(configured, 10) || 0;

  let model = await fetchVideoModel(vid);
  let items = videoListOf(model);
  if (items.length === 0) {
    const fallback = await fetchViaFallbackApi(model);
    if (fallback) {
      model = fallback;
      items = videoListOf(model);
    }
  }
  const media = await resolveFromModel(model, wantDefinition);
  const headers = {
    "User-Agent": MEDIA_UA,
    Referer: MEDIA_REFERER,
  };
  const alternatives: Alternative[] = media.qualities
    .filter((quality) => quality.definition !== media.definition)
    .map((quality) => ({
      id: `quality-${quality.definition}`,
      label: `${quality.definition}P`,
      url: quality.url,
      kind: "mp4",
      headers,
      drm: clearKeyDrm(quality.key),
    }));

  logInfo("hgmj 取流完成", {
    definition: media.definition,
    alternatives: alternatives.length,
  });
  const descriptor: PlaybackDescriptor = {
    url: media.url,
    kind: "mp4",
    headers,
    drm: clearKeyDrm(media.key),
    ...(alternatives.length > 0 ? { alternatives } : {}),
  };
  // 调试开关默认关闭；开启后会原样输出 CENC 内容密钥，日志属于敏感数据。
  if (config.debugPlayback) {
    logInfo("hgmj resolvePlay() 返回值", { ...descriptor });
  }
  return descriptor;
}
