import { defineSource, type SourceDefinition } from "@plugscape/sdk";
import { clearCache } from "./cache.ts";
import { catalog, catalogConfig } from "./catalog.ts";
import { loadConfig } from "./config.ts";
import { getDanmaku } from "./danmaku.ts";
import { getDetail } from "./detail.ts";
import { resetDeviceSession } from "./device.ts";
import { getChannel, home } from "./home.ts";
import { logInfo } from "./logger.ts";
import { resolvePlay } from "./playback.ts";
import { search } from "./search.ts";

/**
 * 红果漫剧插件入口。
 *
 * 提供首页、目录、搜索、详情、CENC ClearKey 取流与静态弹幕。
 */
export default defineSource({
  async init() {
    clearCache();
    resetDeviceSession();
    await loadConfig();
    logInfo("红果漫剧插件初始化完成");
  },
  home,
  getChannel,
  catalogConfig,
  catalog,
  search,
  getDetail,
  resolvePlay,
  getDanmaku,
} satisfies SourceDefinition);
