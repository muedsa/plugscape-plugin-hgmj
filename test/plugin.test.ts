import { readFileSync } from "node:fs";
import type {
  MediaDetail,
  MediaRow,
  PlaybackDescriptor,
  SearchResult,
} from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import {
  createMockHost,
  type MockHost,
  type MockRequest,
  type MockResponse,
} from "@plugscape/testing";
import { describe, expect, test } from "vitest";
import {
  KV_DEVICE,
  KV_IID,
  PLAYBACK_DEVICE_KEY,
  SEARCH_CURSOR_PREFIX,
} from "../src/consts.ts";
import source from "../src/index.ts";
import { hex, md5Bytes } from "../src/protocol/primitives.ts";

const LAND_PAGE_PATH = "/reading/distribution/category/landpage/v/";
const DETAIL_PATH = "/novel/player/multi_video_detail/v1/";
const SEARCH_PATH = "/reading/bookapi/search/tab/v";
const VIDEO_MODEL_PATH = "/novel/player/video_model/v1";

const playbackFixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/playback-vectors.json", import.meta.url),
    "utf8",
  ),
) as {
  spade: { keys: Array<{ key: string; spadeA: string }> };
};

type Json = Record<string, unknown>;

function card(id: string, title: string, count: number): Json {
  return {
    series_id: id,
    series_title: title,
    series_cover: `https://img.example/${id}.jpg`,
    series_intro: `简介：${title}`,
    episode_cnt: count,
    episode_right_text: count > 0 ? `全${count}集` : "",
  };
}

function cards(prefix: string, count: number, label: string): Json[] {
  return Array.from({ length: count }, (_, index) =>
    card(
      `${prefix}${String(index).padStart(2, "0")}`,
      `${label} ${index + 1}`,
      12 + index,
    ),
  );
}

function selectorRows(): Json[] {
  return [
    {
      type: "genre",
      row_name: "全部体裁",
      items: [{ selector_item_id: "comic_series", show_name: "漫剧" }],
    },
    {
      type: "category_dim_theme",
      row_name: "全部主题",
      items: [
        { selector_item_id: "cate_theme_1", show_name: "动作" },
        { selector_item_id: "cate_theme_2", show_name: "冒险" },
      ],
    },
    {
      type: "sort",
      row_name: "全部推荐",
      items: [
        { selector_item_id: "online_time", show_name: "最新上架" },
        { selector_item_id: "hot_score", show_name: "最高热度" },
      ],
    },
    {
      type: "category_dim_art_style",
      row_name: "全部画风",
      items: [{ id: "art_3d", show_name: "3D漫" }],
    },
  ];
}

function searchTab(overrides: Json): Json {
  return {
    tab_type: 19,
    search_id: "",
    passback: "",
    next_offset: "",
    has_more: false,
    data: [],
    ...overrides,
  };
}

function mockResponse(request: MockRequest): MockResponse {
  const url = new URL(request.url);
  if (url.pathname === LAND_PAGE_PATH) {
    const body = JSON.parse(
      typeof request.body === "string" ? request.body : "{}",
    ) as {
      offset?: number;
      need_selector_panel?: boolean;
      select_items?: Record<string, string[]>;
    };
    if (body.need_selector_panel) {
      return {
        json: {
          code: 0,
          data: { video_data: [], selector_rows: selectorRows() },
        },
      };
    }
    const selectItems = body.select_items ?? {};
    if (selectItems.category_dim_theme?.[0]) {
      return {
        json: {
          code: 0,
          data: {
            video_data: [
              card("250001", "筛选作品 A", 3),
              card("250002", "筛选作品 B", 4),
            ],
          },
        },
      };
    }
    if ((body.offset ?? 0) >= 20) {
      return {
        json: {
          code: 0,
          data: { video_data: cards("30000", 3, "第二页作品") },
        },
      };
    }
    if (selectItems.sort?.[0] === "online_time") {
      return {
        json: {
          code: 0,
          data: { video_data: cards("20000", 20, "最新作品") },
        },
      };
    }
    return {
      json: { code: 0, data: { video_data: cards("10000", 20, "热播作品") } },
    };
  }

  if (url.pathname === DETAIL_PATH) {
    const parsed = JSON.parse(
      typeof request.body === "string" ? request.body : "{}",
    ) as { series_id?: string };
    const seriesId =
      url.searchParams.get("series_id") ?? parsed.series_id ?? "";
    return {
      json: {
        code: 0,
        data: {
          [seriesId]: {
            video_data: {
              series_id: seriesId,
              series_title: "详情测试作品",
              series_cover: "https://img.example/detail.jpg",
              series_intro: "详情简介",
              episode_cnt: 2,
              episode_right_text: "全2集",
              video_list: [
                { vid: "500002", vid_index: 2 },
                { vid: "500001", vid_index: 1 },
              ],
            },
          },
        },
      },
    };
  }

  if (url.pathname === SEARCH_PATH) {
    if (url.searchParams.get("search_id") === "cursor-1") {
      return {
        json: {
          code: 0,
          data: {
            search_tabs: [
              searchTab({
                data: [
                  {
                    cell_name: "第二页作品",
                    video_data: {
                      series_id: "400002",
                      title: "第二页作品",
                      cover: "https://img.example/400002.jpg",
                      episode_cnt: 0,
                    },
                  },
                ],
              }),
            ],
          },
        },
      };
    }
    return {
      json: {
        code: 0,
        data: {
          search_tabs: [
            searchTab({
              search_id: "cursor-1",
              passback: "pass-1",
              next_offset: "37",
              has_more: true,
              data: [
                {
                  search_high_light: { title: { text: "<em>星际</em>求生" } },
                  video_data: [
                    {
                      series_id: "400001",
                      series_title: "旧标题",
                      series_cover: { url: "//img.example/400001.jpg" },
                      series_intro: "搜索简介",
                      episode_cnt: 12,
                    },
                  ],
                  cell_name: "旧标题",
                },
              ],
            }),
          ],
        },
      },
    };
  }

  if (url.pathname === "/service/2/device_register/") {
    return {
      json: {
        code: 0,
        device_id: "333333333333333333",
        install_id: "444444444444444444",
      },
    };
  }

  if (url.pathname === VIDEO_MODEL_PATH) {
    return {
      json: {
        code: 0,
        data: {
          video_model: {
            video_list: [
              {
                main_url: "https://cdn.example/video-1080.mp4",
                quality_desc: "1080P",
                codec_type: "h264",
                spade_a: playbackFixture.spade.keys[0].spadeA,
              },
              {
                main_url: "https://cdn.example/video-720.mp4",
                quality_desc: "720P",
                codec_type: "h264",
                spade_a: playbackFixture.spade.keys[1].spadeA,
              },
            ],
          },
        },
      },
    };
  }

  return { status: 404, json: { code: 404 } };
}

function baseStorage(): Record<string, unknown> {
  return {
    [KV_DEVICE]: "123456789012345678",
    [KV_IID]: "987654321098765432",
    [PLAYBACK_DEVICE_KEY]: {
      deviceId: "111111111111111111",
      iid: "222222222222222222",
      cdid: "test-cdid",
    },
  };
}

async function withHost<T>(
  run: (host: MockHost) => Promise<T>,
  storage: Record<string, unknown> = baseStorage(),
  settings?: Record<string, string>,
): Promise<T> {
  const host = createMockHost({
    storage,
    http: mockResponse,
    ...(settings ? { settings } : {}),
  });
  try {
    return await run(host);
  } finally {
    host.restore();
  }
}

describe("红果漫剧插件", () => {
  test("package.json 与 plugin.json 的版本、入口和能力一致", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    const manifest = JSON.parse(
      readFileSync(new URL("../plugin.json", import.meta.url), "utf8"),
    ) as {
      version: string;
      entry: string;
      capabilities: Record<string, unknown>;
      channels: Array<{ id: string; title: string }>;
      settings: Array<{ key: string; default?: string }>;
    };

    expect(manifest.version).toBe(pkg.version);
    expect(manifest.entry).toBe("main.js");
    expect(manifest.capabilities).toMatchObject({
      home: true,
      catalog: true,
      search: true,
      globalSearch: true,
      danmaku: ["custom"],
    });
    expect(manifest.channels.map((channel) => channel.id)).toEqual([
      "hot",
      "latest",
    ]);
    expect(source.home).toBeTypeOf("function");
    expect(source.getChannel).toBeTypeOf("function");
    expect(source.catalogConfig).toBeTypeOf("function");
    expect(source.catalog).toBeTypeOf("function");
    expect(source.search).toBeTypeOf("function");
    expect(source.getDetail).toBeTypeOf("function");
    expect(source.resolvePlay).toBeTypeOf("function");
    expect(source.getDanmaku).toBeTypeOf("function");
    expect(manifest.settings).toEqual([
      expect.objectContaining({ key: "quality", default: "auto" }),
      expect.objectContaining({
        key: "debugPlayback",
        type: "switch",
        default: "false",
      }),
    ]);
  });

  test("入口可以初始化", async () => {
    await withHost(async (host) => {
      await source.init?.();
      expect(host.log.entries).toEqual([
        { level: "info", message: "红果漫剧插件初始化完成" },
      ]);
    });
  });

  test("首页、渠道与目录共用同一套数据", async () => {
    await withHost(async (host) => {
      const home = await host.call<{ rows: MediaRow[] }>(source, "home");
      expect(home.rows.map((row) => row.id)).toEqual([
        "home-hot",
        "home-latest",
      ]);
      expect(home.rows.map((row) => row.title)).toEqual([
        "热播漫剧",
        "最新漫剧",
      ]);
      expect(home.rows[0].items).toHaveLength(20);
      expect(home.rows[1].items[0]).toMatchObject({
        id: "2000000",
        title: "最新作品 1",
        subtitle: "漫剧",
      });
      expect(home.rows[0].items[0].cover?.url).toBe(
        "https://img.example/1000000.jpg",
      );

      const requestsAfterHome = host.http.requests.length;
      const channel = await host.call<{ items: unknown[] }>(
        source,
        "getChannel",
        ["hot"],
      );
      expect(channel.items).toEqual(home.rows[0].items);
      expect(host.http.requests).toHaveLength(requestsAfterHome);
      await expect(
        host.call(source, "getChannel", ["missing"]),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      const config = await host.call<{
        groups: Array<{
          key: string;
          options: Array<{ label: string; value: string; selected?: boolean }>;
        }>;
      }>(source, "catalogConfig");
      expect(config.groups.map((group) => group.key)).toEqual([
        "category_dim_theme",
        "sort",
        "category_dim_art_style",
      ]);
      expect(config.groups[0].options).toEqual([
        { label: "全部", value: "", selected: true },
        { label: "动作", value: "cate_theme_1" },
        { label: "冒险", value: "cate_theme_2" },
      ]);
      expect(config.groups[2].options[1]).toEqual({
        label: "3D漫",
        value: "art_3d",
      });

      const first = await host.call<{
        items: Array<{ id: string }>;
        next?: string;
      }>(source, "catalog", [{}]);
      expect(first.items).toHaveLength(20);
      expect(first.next).toBe("2");
      const page1Request = JSON.parse(
        String(host.http.requests.at(-1)?.body),
      ) as {
        offset: number;
        need_selector_panel: boolean;
        select_items: Record<string, string[]>;
      };
      expect(page1Request).toMatchObject({
        offset: 0,
        need_selector_panel: false,
        select_items: {
          genre: ["comic_series"],
          sort: ["hot_score"],
        },
      });

      const second = await host.call<{
        items: unknown[];
        next?: string;
      }>(source, "catalog", [{}, "2"]);
      expect(second.items).toHaveLength(3);
      expect(second.next).toBeUndefined();

      const filtered = await host.call<{
        items: Array<{ title: string }>;
        next?: string;
      }>(source, "catalog", [
        {
          category_dim_theme: ["cate_theme_1"],
          sort: ["online_time"],
        },
      ]);
      expect(filtered.items.map((item) => item.title)).toEqual([
        "筛选作品 A",
        "筛选作品 B",
      ]);
      const filteredRequest = JSON.parse(
        String(host.http.requests.at(-1)?.body),
      ) as { select_items: Record<string, string[]> };
      expect(filteredRequest.select_items).toEqual({
        genre: ["comic_series"],
        category_dim_theme: ["cate_theme_1"],
        sort: ["online_time"],
      });

      await expect(
        host.call(source, "catalog", [{}, "not-a-page"]),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    });
  });

  test("搜索按页保存并匹配游标，空关键词不发请求", async () => {
    await withHost(async (host) => {
      const first = await host.call<SearchResult>(source, "search", [
        "星际求生",
        { page: 1 },
      ]);
      expect(first.items).toHaveLength(1);
      expect(first.items[0]).toMatchObject({
        id: "400001",
        title: "星际求生",
        badge: "全12集",
      });
      expect(first.items[0].cover?.url).toBe("https://img.example/400001.jpg");
      expect(first.hasMore).toBe(true);

      const snapshot = host.storage.snapshot();
      const cursorKey = Object.keys(snapshot).find((key) =>
        key.startsWith(SEARCH_CURSOR_PREFIX),
      );
      expect(cursorKey).toBeDefined();
      expect(snapshot[cursorKey as string]).toMatchObject({
        page: 2,
        searchId: "cursor-1",
        passback: "pass-1",
        nextOffset: "37",
      });

      const second = await host.call<SearchResult>(source, "search", [
        "星际求生",
        { page: 2 },
      ]);
      expect(second.hasMore).toBe(false);
      expect(second.items[0]).toMatchObject({
        id: "400002",
        title: "第二页作品",
        badge: "待上线",
      });

      const searchRequests = host.http.requests.filter(
        (request) => new URL(request.url).pathname === SEARCH_PATH,
      );
      expect(searchRequests).toHaveLength(2);
      const page2Query = new URL(searchRequests[1].url).searchParams;
      expect(page2Query.get("offset")).toBe("37");
      expect(page2Query.get("search_id")).toBe("cursor-1");
      expect(page2Query.get("passback")).toBe("pass-1");
      expect(page2Query.get("query")).toBe("星际求生");
      expect(
        Object.keys(host.storage.snapshot()).some((key) =>
          key.startsWith(SEARCH_CURSOR_PREFIX),
        ),
      ).toBe(false);

      const requestsBeforeEmpty = host.http.requests.length;
      const empty = await host.call<SearchResult>(source, "search", ["  "]);
      expect(empty).toEqual({ items: [] });
      expect(host.http.requests).toHaveLength(requestsBeforeEmpty);
    });
  });

  test("首次搜索会注册匿名播放设备，二进制请求体与摘要一致", async () => {
    await withHost(
      async (host) => {
        const result = await host.call<SearchResult>(source, "search", [
          "星际求生",
        ]);
        expect(result.items).toHaveLength(1);
        const snapshot = host.storage.snapshot();
        expect(snapshot[PLAYBACK_DEVICE_KEY]).toMatchObject({
          deviceId: "333333333333333333",
          iid: "444444444444444444",
        });
        const registration = host.http.requests.find(
          (request) =>
            new URL(request.url).pathname === "/service/2/device_register/",
        );
        expect(registration?.method).toBe("POST");
        expect(registration?.body).toBeInstanceOf(Uint8Array);
        const body = registration?.body as Uint8Array;
        expect(registration?.headers["x-ss-stub"]).toBe(
          hex(md5Bytes(Array.from(body))).toUpperCase(),
        );
      },
      {
        [KV_DEVICE]: "123456789012345678",
        [KV_IID]: "987654321098765432",
      },
    );
  });

  test("详情返回排序后的分集，取流返回 CENC 密钥与备用清晰度", async () => {
    await withHost(async (host) => {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "10000",
      ]);
      expect(detail.id).toBe("10000");
      expect(detail.title).toBe("详情测试作品");
      expect(detail.description).toBe("详情简介");
      expect(detail.status).toBe("全2集");
      expect(detail.tags).toEqual(["漫剧", "短剧"]);
      expect(detail.episodes?.map((episode) => episode.id)).toEqual([
        "10000:500001",
        "10000:500002",
      ]);
      expect(detail.episodes?.[0]).toMatchObject({
        title: "第1集",
        index: 1,
        canonicalEpisodeId: "10000:1",
        extras: { seriesId: "10000", vid: "500001" },
        danmaku: { type: "custom", static: true },
      });

      const [spade1080, spade720] = playbackFixture.spade.keys;
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        detail.episodes?.[0],
      ]);
      expect(play).toMatchObject({
        url: "https://cdn.example/video-1080.mp4",
        kind: "mp4",
        headers: {
          "User-Agent": "com.phoenix.read/73532",
          Referer: "https://novel.snssdk.com/",
        },
        drm: {
          type: "clearkey",
          keys: [{ key: spade1080?.key }],
        },
      });
      expect(play.alternatives).toEqual([
        {
          id: "quality-720",
          label: "720P",
          url: "https://cdn.example/video-720.mp4",
          kind: "mp4",
          headers: {
            "User-Agent": "com.phoenix.read/73532",
            Referer: "https://novel.snssdk.com/",
          },
          drm: {
            type: "clearkey",
            keys: [{ key: spade720?.key }],
          },
        },
      ]);
      const modelRequest = host.http.requests.find(
        (request) => new URL(request.url).pathname === VIDEO_MODEL_PATH,
      );
      expect(modelRequest?.method).toBe("POST");
      expect(modelRequest?.headers["Content-Encoding"]).toBe("gzip");
      expect(modelRequest?.body).toBeInstanceOf(Uint8Array);
      expect(
        host.log.entries.some((entry) =>
          entry.message.includes("hgmj 取流完成"),
        ),
      ).toBe(true);
      expect(
        host.log.entries.some((entry) =>
          entry.message.includes("hgmj resolvePlay() 返回值"),
        ),
      ).toBe(false);

      const requestsBeforeInvalid = host.http.requests.length;
      await expect(
        host.call(source, "resolvePlay", [
          { id: "bad", title: "bad", extras: {} },
        ]),
      ).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
      });
      await expect(
        host.call(source, "getDetail", ["bad-id"]),
      ).rejects.toBeInstanceOf(SourceError);
      expect(host.http.requests).toHaveLength(requestsBeforeInvalid);
    });
  });

  test("quality 设置决定主清晰度，alternatives 只放其他清晰度", async () => {
    await withHost(
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "10000",
        ]);
        const [spade1080, spade720] = playbackFixture.spade.keys;
        const play = await host.call<PlaybackDescriptor>(
          source,
          "resolvePlay",
          [detail.episodes?.[0]],
        );
        expect(play.url).toBe("https://cdn.example/video-720.mp4");
        expect(play.drm).toEqual({
          type: "clearkey",
          keys: [{ key: spade720?.key }],
        });
        expect(play.alternatives?.map((item) => item.id)).toEqual([
          "quality-1080",
        ]);
        expect(play.alternatives?.[0].drm).toEqual({
          type: "clearkey",
          keys: [{ key: spade1080?.key }],
        });
      },
      baseStorage(),
      { quality: "720" },
    );
  });

  test("debugPlayback 开启时才记录完整取流返回值", async () => {
    await withHost(
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "10000",
        ]);
        const play = await host.call<PlaybackDescriptor>(
          source,
          "resolvePlay",
          [detail.episodes?.[0]],
        );
        const label = "hgmj resolvePlay() 返回值 ";
        const log = host.log.entries.find((entry) =>
          entry.message.startsWith(label),
        );
        expect(log).toBeDefined();
        const payload = log?.message.slice(label.length) ?? "";
        expect(JSON.parse(payload)).toEqual(play);
        const primaryKey = play.drm?.keys[0]?.key;
        expect(primaryKey).toMatch(/^[0-9a-f]{32}$/);
        expect(payload).toContain(String(primaryKey));
      },
      baseStorage(),
      { debugPlayback: "true" },
    );
  });
});
