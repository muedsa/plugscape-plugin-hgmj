export const API_HOST = "https://api5-normal-sinfonlineb.fqnovel.com";
export const LANDPAGE_URL = `${API_HOST}/reading/distribution/category/landpage/v/`;
export const SEARCH_TAB_URL =
  "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v";
export const MULTI_DETAIL_URL = `${API_HOST}/reading/bookapi/multi-detail/v`;
export const VIDEO_DETAIL_HOSTS = [
  "https://api5-normal-sinfonlineb.fqnovel.com",
  "https://api5-normal-hl.fqnovel.com",
  "https://api5-normal-lq.fqnovel.com",
  "https://api5-normal-sinfonlinea.fqnovel.com",
];
export const MULTI_VIDEO_DETAIL_PATH = "/novel/player/multi_video_detail/v1/";
export const VIDEO_DETAIL_PATH = "/novel/player/video_detail/v1/";

export const APP_UA =
  "com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
export const VERSION_NAME = "7.3.5.32";
export const VERSION_CODE = "73532";
export const DEVICE_MODEL = "25053RT47C";
export const DEVICE_BRAND = "Redmi";

export const SEARCH_VERSION_NAME = "7.2.2.32";
export const SEARCH_VERSION_CODE = "72232";
export const SEARCH_UA =
  "com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)";
export const SEARCH_TAB_TYPE = 19;
export const SEARCH_COUNT = 20;
export const SEARCH_MAX_PAGE = 50;
export const SEARCH_MAX_KEYWORD_LENGTH = 80;

export const CATALOG_GENRE = "comic_series";
export const LAND_PAGE_SIZE = 20;

export const HOME_SECTIONS = [
  {
    id: "home-hot",
    title: "热播漫剧",
    sort: "hot_score",
    channelId: "hot",
  },
  {
    id: "home-latest",
    title: "最新漫剧",
    sort: "online_time",
    channelId: "latest",
  },
] as const;

export const KV_DEVICE = "hgmj.client.device_id";
export const KV_IID = "hgmj.client.install_id";
export const PLAYBACK_DEVICE_KEY = "hgmj.playback.device";
export const SEARCH_CURSOR_PREFIX = "hgmj.search.cursor.";
export const SEARCH_CURSOR_TTL_MS = 30 * 60_000;
export const SEARCH_CURSOR_LIMIT = 30;

export const LAND_PAGE_CACHE_TTL_MS = 30_000;
export const SELECTOR_CACHE_TTL_MS = 10 * 60_000;
export const DETAIL_CACHE_TTL_MS = 5 * 60_000;
export const DANMAKU_CACHE_TTL_MS = 5 * 60_000;

export const COMMENT_LIST_HOST = "https://api5-normal-sinfonlinea.fqnovel.com";
export const DANMAKU_WINDOW_MS = 30_000;
export const DANMAKU_MAX_WINDOWS = 16;
export const DANMAKU_MAX_COMMENTS = 400;
export const DANMAKU_WINDOW_COUNT = 90;

export const REQUEST_TIMEOUT_MS = 20_000;
export const REGISTER_TIMEOUT_MS = 12_000;
export const REGISTER_RETRY_MS = 10_000;

export const REGISTER_URL =
  "https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1";
export const KDF_SALT_HEX =
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58";
export const SPADE_CONSTANTS = KDF_SALT_HEX;

export const PLAY_VIDEO_API =
  "https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/v1/";
export const PLAY_VIDEO_LEGACY_HOSTS = [
  "https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/v1/",
  "https://api5-normal-hl.fqnovel.com/novel/player/multi_video_model/v1/",
];
export const PLAYBACK_UA =
  "com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)";
export const PLAYBACK_VERSION_CODE = "73932";
export const PLAYBACK_VERSION_NAME = "7.3.9.32";
export const MEDIA_UA = "com.phoenix.read/73532";
export const MEDIA_REFERER = "https://novel.snssdk.com/";
