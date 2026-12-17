import type {
  CatalogConfig,
  ChannelContent,
  DanmakuComment,
  MediaDetail,
  MediaRow,
  PlaybackDescriptor,
  SearchResult,
} from "@plugscape/sdk";
import { createMockHost, type MockRequest } from "@plugscape/testing";
import { describe, expect, test } from "vitest";
import source from "../src/index.ts";

const enabled = process.env.HGMJ_LIVE === "1";

async function proxy(request: MockRequest) {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: (request.method === "GET" || request.method === "HEAD"
      ? undefined
      : request.body) as BodyInit | undefined,
  });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: new Uint8Array(await response.arrayBuffer()),
  };
}

describe.skipIf(!enabled)("hgmj 线上冒烟（HGMJ_LIVE=1）", () => {
  test("首页、渠道、目录、搜索、详情、取流与弹幕返回当前线上结构", async () => {
    const host = createMockHost({ http: proxy });
    try {
      const home = await host.call<{ rows: MediaRow[] }>(source, "home");
      expect(home.rows.length).toBeGreaterThan(0);
      const firstRow = home.rows.find((row) => row.items.length > 0);
      expect(firstRow).toBeDefined();
      const firstItem = firstRow?.items[0];
      expect(firstItem?.id).toBeTruthy();
      expect(firstItem?.title).toBeTruthy();

      const channel = await host.call<ChannelContent>(source, "getChannel", [
        firstRow?.id === "home-latest" ? "latest" : "hot",
      ]);
      expect(channel.items.length).toBeGreaterThan(0);

      const config = await host.call<CatalogConfig>(source, "catalogConfig");
      expect(Array.isArray(config.groups)).toBe(true);
      const page = await host.call<{ items: unknown[]; next?: string }>(
        source,
        "catalog",
        [{}],
      );
      expect(page.items.length).toBeGreaterThan(0);

      const searched = await host.call<SearchResult>(source, "search", [
        firstItem?.title ?? "",
      ]);
      expect(Array.isArray(searched.items)).toBe(true);
      expect(typeof searched.hasMore).toBe("boolean");

      const detail = await host.call<MediaDetail>(source, "getDetail", [
        firstItem?.id ?? "",
      ]);
      expect(detail.id).toBe(firstItem?.id);
      expect(detail.title).toBeTruthy();
      expect(Array.isArray(detail.tags)).toBe(true);
      expect(Array.isArray(detail.episodes)).toBe(true);
      expect((detail.episodes?.length ?? 0) > 0).toBe(true);

      const episode = detail.episodes?.[0];
      expect(episode).toBeDefined();
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toMatch(/^https?:\/\//);
      expect(play.kind).toBe("mp4");
      expect(play.drm?.type).toBe("clearkey");
      expect(play.drm?.keys.length).toBeGreaterThan(0);
      for (const key of play.drm?.keys ?? []) {
        expect(key.key).toMatch(/^[0-9a-f]{32}$/i);
      }
      for (const alternative of play.alternatives ?? []) {
        expect(alternative.url).toMatch(/^https?:\/\//);
        expect(alternative.drm?.type).toBe("clearkey");
        for (const key of alternative.drm?.keys ?? []) {
          expect(key.key).toMatch(/^[0-9a-f]{32}$/i);
        }
      }

      expect(episode?.danmaku).toEqual({
        type: "custom",
        static: true,
      });
      const danmaku = await host.call<DanmakuComment[]>(source, "getDanmaku", [
        episode,
      ]);
      expect(Array.isArray(danmaku)).toBe(true);
      expect(danmaku.length).toBeLessThanOrEqual(400);
      expect(new Set(danmaku.map((comment) => comment.id)).size).toBe(
        danmaku.length,
      );
      for (let index = 0; index < danmaku.length; index++) {
        const comment = danmaku[index];
        expect(comment.timeMs).toBeGreaterThanOrEqual(0);
        expect(comment.text.length).toBeGreaterThan(0);
        expect(comment.color).toBe(0xffffff);
        if (index > 0) {
          expect(danmaku[index - 1].timeMs).toBeLessThanOrEqual(comment.timeMs);
        }
      }
    } finally {
      host.restore();
    }
  }, 180_000);
});
