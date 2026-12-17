import type { DanmakuComment, Episode } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import {
  createMockHost,
  type MockHost,
  type MockRequest,
  type MockResponse,
} from "@plugscape/testing";
import { describe, expect, test } from "vitest";
import { fetchAllDanmaku } from "../src/api/comment.ts";
import source from "../src/index.ts";

const COMMENT_PATH_PREFIX = "/novel/commentapi/comment/list/";

function episodeOf(vid = "500001", seriesId = "10000"): Episode {
  return {
    id: `${seriesId}:${vid}`,
    title: "第1集",
    index: 1,
    extras: { seriesId, vid },
    danmaku: { type: "custom", static: true },
  };
}

function commentRow(
  text: string,
  offsetTime: number | string,
  direct = false,
): Record<string, unknown> {
  if (direct) return { text, expand: { offset_time: offsetTime } };
  return {
    comment: {
      common: {
        content: { text },
        text: "不应优先被采用",
      },
      expand: { offset_time: offsetTime },
    },
  };
}

function windowJson(
  rows: Array<Record<string, unknown>>,
  options: { hasMore: boolean; cursor: string; nextMs?: number },
): MockResponse {
  return {
    json: {
      code: 0,
      data: {
        data_list: rows,
        common_list_info: {
          has_more: options.hasMore,
          cursor: options.cursor,
        },
        extra: {
          next_query_danmaku_list_time: String(options.nextMs ?? 0),
        },
      },
    },
  };
}

function parseBody(request: MockRequest): Record<string, unknown> {
  return JSON.parse(
    typeof request.body === "string" ? request.body : "{}",
  ) as Record<string, unknown>;
}

function isCommentRequest(request: MockRequest): boolean {
  return new URL(request.url).pathname.startsWith(COMMENT_PATH_PREFIX);
}

async function withCommentHost<T>(
  respond: (request: MockRequest, index: number) => MockResponse,
  run: (host: MockHost) => Promise<T>,
): Promise<T> {
  let index = 0;
  const host = createMockHost({
    http: (request) => {
      if (isCommentRequest(request)) return respond(request, index++);
      return { status: 404, json: { code: 404 } };
    },
  });
  try {
    return await run(host);
  } finally {
    host.restore();
  }
}

describe("静态弹幕", () => {
  test("分窗拉取、归一化、去重排序并命中缓存", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const requests: MockRequest[] = [];
    await withCommentHost(
      (request, index) => {
        bodies.push(parseBody(request));
        requests.push(request);
        if (index === 0) {
          return windowJson(
            [
              commentRow("第一行\r\n第二行", "1234"),
              commentRow("重复弹幕", 2000),
              commentRow("负时间", -50),
              commentRow("   ", 5000),
              commentRow("直接文本", "1000", true),
            ],
            { hasMore: true, cursor: "cursor-1", nextMs: 31000 },
          );
        }
        return windowJson(
          [commentRow("重复弹幕", 2000), commentRow("第二条", 4500)],
          { hasMore: false, cursor: "cursor-2" },
        );
      },
      async (host) => {
        const comments = await host.call<DanmakuComment[]>(
          source,
          "getDanmaku",
          [episodeOf()],
        );
        expect(comments.map((comment) => comment.timeMs)).toEqual([
          0, 1000, 1230, 2000, 4500,
        ]);
        expect(comments.map((comment) => comment.text)).toEqual([
          "负时间",
          "直接文本",
          "第一行 第二行",
          "重复弹幕",
          "第二条",
        ]);
        for (const comment of comments) {
          expect(comment.color).toBe(0xffffff);
          expect(comment.id).toEqual(
            `hgmj-500001-${comment.timeMs}-${comment.text}`,
          );
        }
        expect(new Set(comments.map((comment) => comment.id)).size).toBe(5);

        expect(requests).toHaveLength(2);
        const firstUrl = new URL(requests[0].url);
        expect(firstUrl.pathname).toBe(`${COMMENT_PATH_PREFIX}500001/v1/`);
        expect(firstUrl.hostname).toBe("api5-normal-sinfonlinea.fqnovel.com");
        expect(firstUrl.searchParams.get("version_code")).toBe("73532");
        expect(firstUrl.searchParams.get("version_name")).toBe("7.3.5.32");
        expect(firstUrl.searchParams.get("manifest_version_code")).toBe(
          "73532",
        );
        expect(firstUrl.searchParams.get("update_version_code")).toBe("73532");
        expect(firstUrl.searchParams.get("pv_player")).toBe("73532");
        expect(requests[0].headers["comment-source"]).toBe("601");
        expect(requests[0].headers["server-channel"]).toBe("1000");

        expect(bodies[0]).toMatchObject({
          comment_source: 601,
          server_channel: 1000,
          group_id: "500001",
          group_type: 30,
          comment_type: 20,
          sort: 1,
          count: 90,
          cursor: "",
          aid: 8662,
          compliance_status: 0,
          business_param: {
            book_id: "10000",
            start_offset_time: 0,
            playlet_item_duration: 0,
            need_danmaku_guide_type: [1, 3, 4, 2],
          },
        });
        expect(bodies[1]).toMatchObject({
          cursor: "cursor-1",
          business_param: {
            book_id: "10000",
            start_offset_time: 61000,
          },
        });

        const requestsBeforeCacheHit = host.http.requests.length;
        const cached = await host.call<DanmakuComment[]>(source, "getDanmaku", [
          episodeOf(),
        ]);
        expect(cached).toEqual(comments);
        expect(host.http.requests).toHaveLength(requestsBeforeCacheHit);
        expect(
          host.log.entries.some((entry) =>
            entry.message.includes("hgmj 弹幕加载完成"),
          ),
        ).toBe(true);
      },
    );
  });

  test("首窗接口失败会抛出 SourceError，失败不缓存且可重试", async () => {
    await withCommentHost(
      (_request, index) => {
        if (index === 0) {
          return { json: { code: 40001, message: "bad comment request" } };
        }
        return windowJson([commentRow("重试后弹幕", 1000)], {
          hasMore: false,
          cursor: "",
        });
      },
      async (host) => {
        await expect(
          host.call(source, "getDanmaku", [episodeOf("500002")]),
        ).rejects.toMatchObject({
          code: "NETWORK",
          message: expect.stringContaining("code=40001"),
        });
        expect(
          host.log.entries.some(
            (entry) =>
              entry.level === "warn" && entry.message.includes("hgmj 弹幕"),
          ),
        ).toBe(true);
        const comments = await host.call<DanmakuComment[]>(
          source,
          "getDanmaku",
          [episodeOf("500002")],
        );
        expect(comments).toHaveLength(1);
        expect(comments[0].text).toBe("重试后弹幕");
        expect(
          host.http.requests.filter(
            (request) =>
              new URL(request.url).pathname ===
              `${COMMENT_PATH_PREFIX}500002/v1/`,
          ),
        ).toHaveLength(2);
      },
    );
  });

  test("后续窗口失败时保留已取到的部分", async () => {
    await withCommentHost(
      (_request, index) => {
        if (index === 0) {
          return windowJson([commentRow("首窗弹幕", 1000)], {
            hasMore: true,
            cursor: "cursor-1",
            nextMs: 30000,
          });
        }
        return { status: 500, json: { code: 500 } };
      },
      async (host) => {
        const comments = await host.call<DanmakuComment[]>(
          source,
          "getDanmaku",
          [episodeOf("500003")],
        );
        expect(comments.map((comment) => comment.text)).toEqual(["首窗弹幕"]);
        expect(
          host.log.entries.some(
            (entry) =>
              entry.level === "warn" &&
              entry.message.includes("hgmj 弹幕窗口获取失败"),
          ),
        ).toBe(true);
      },
    );
  });

  test("最多请求 16 个窗口", async () => {
    let calls = 0;
    const host = createMockHost({
      http: (request) => {
        if (!isCommentRequest(request)) {
          return { status: 404, json: { code: 404 } };
        }
        const index = calls++;
        return windowJson([commentRow(`窗口${index}`, index * 1000)], {
          hasMore: true,
          cursor: `cursor-${index}`,
          nextMs: (index + 1) * 30000,
        });
      },
    });
    try {
      const comments = await fetchAllDanmaku("500004", "10000");
      expect(comments).toHaveLength(16);
      expect(calls).toBe(16);
    } finally {
      host.restore();
    }
  });

  test("最多返回 400 条并提前停止", async () => {
    let calls = 0;
    const host = createMockHost({
      http: (request) => {
        if (!isCommentRequest(request)) {
          return { status: 404, json: { code: 404 } };
        }
        const index = calls++;
        const rows = Array.from({ length: 90 }, (_, rowIndex) =>
          commentRow(`窗口${index}-${rowIndex}`, index * 100000 + rowIndex),
        );
        return windowJson(rows, {
          hasMore: true,
          cursor: `cursor-${index}`,
          nextMs: (index + 1) * 300000,
        });
      },
    });
    try {
      const comments = await fetchAllDanmaku("500005", "10000");
      expect(comments).toHaveLength(400);
      expect(calls).toBe(5);
    } finally {
      host.restore();
    }
  });

  test("缺少 vid 时抛 INVALID_ARGUMENT，不发起请求", async () => {
    await withCommentHost(
      () => {
        throw new Error("不应发起弹幕请求");
      },
      async (host) => {
        await expect(
          host.call(source, "getDanmaku", [
            { id: "bad", title: "bad", extras: { seriesId: "10000" } },
          ]),
        ).rejects.toBeInstanceOf(SourceError);
        expect(host.http.requests.filter(isCommentRequest)).toHaveLength(0);
      },
    );
  });
});
