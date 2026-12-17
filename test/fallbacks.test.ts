import { readFileSync } from "node:fs";
import type { Episode, PlaybackDescriptor } from "@plugscape/sdk";
import {
  createMockHost,
  type MockRequest,
  type MockResponse,
} from "@plugscape/testing";
import { describe, expect, test } from "vitest";
import source from "../src/index.ts";
import { V5_PATHS } from "../src/protocol/v5-data.ts";

const REGISTER_PATH = "/service/2/device_register/";
const LEGACY_PATH = "/novel/player/multi_video_model/v1/";
const FALLBACK_API = "https://fallback.example/playback-model";

const playbackFixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/playback-vectors.json", import.meta.url),
    "utf8",
  ),
) as {
  spade: { keys: Array<{ key: string; spadeA: string }> };
};

const episode: Episode = {
  id: "10000:500001",
  title: "第1集",
  index: 1,
  extras: { vid: "500001" },
};

function pathOf(request: MockRequest): string {
  return new URL(request.url).pathname;
}

function deviceResponse(): MockResponse {
  return {
    json: {
      code: 0,
      device_id: "333333333333333333",
      install_id: "444444444444444444",
    },
    headers: {
      "set-cookie": [
        "install_id=444444444444444444; Path=/",
        "ttreq=req-from-header; Path=/",
        "store-region=cn-he; Path=/",
        "store-region-src=did; Path=/",
      ],
    },
  };
}

function modelResponse(url = "https://cdn.example/fallback.mp4"): MockResponse {
  return {
    json: {
      code: 0,
      data: {
        video_model: {
          video_list: [
            {
              main_url: url,
              quality_desc: "1080P",
              codec_type: "h264",
              spade_a: playbackFixture.spade.keys[0].spadeA,
            },
          ],
        },
      },
    },
  };
}

describe("取流兜底链", () => {
  for (const targetPath of V5_PATHS.slice(1)) {
    test(`第一条 v5 路径失败时继续到 ${targetPath}`, async () => {
      const paths: string[] = [];
      let registrations = 0;
      const host = createMockHost({
        http: (request) => {
          const path = pathOf(request);
          paths.push(path);
          if (path === REGISTER_PATH) {
            registrations++;
            return deviceResponse();
          }
          if (path === V5_PATHS[0]) {
            return { json: { code: 100001, message: "invalid param" } };
          }
          if (path === targetPath) {
            return modelResponse(
              `https://cdn.example/${targetPath.includes("preload") ? "preload" : "player"}.mp4`,
            );
          }
          return { status: 404, json: { code: 404 } };
        },
      });
      try {
        const play = await host.call<PlaybackDescriptor>(
          source,
          "resolvePlay",
          [episode],
        );
        expect(play.url).toBe(
          `https://cdn.example/${targetPath.includes("preload") ? "preload" : "player"}.mp4`,
        );
        expect(paths.filter((path) => path === targetPath)).toHaveLength(1);
        expect(registrations).toBeGreaterThanOrEqual(2);
        expect(paths.indexOf(V5_PATHS[0])).toBeLessThan(
          paths.indexOf(targetPath),
        );
      } finally {
        host.restore();
      }
    });
  }

  test("v5 三条路径都失败时走 legacy，并携带注册 Cookie", async () => {
    const requests: MockRequest[] = [];
    let registrations = 0;
    const host = createMockHost({
      http: (request) => {
        requests.push(request);
        const path = pathOf(request);
        if (path === REGISTER_PATH) {
          registrations++;
          return deviceResponse();
        }
        if (V5_PATHS.includes(path)) {
          return { json: { code: 100001, message: "invalid param" } };
        }
        if (path === LEGACY_PATH)
          return modelResponse("https://cdn.example/legacy.mp4");
        return { status: 404, json: { code: 404 } };
      },
    });
    try {
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe("https://cdn.example/legacy.mp4");
      expect(registrations).toBe(4);
      const legacyRequest = requests.find(
        (request) => pathOf(request) === LEGACY_PATH,
      );
      expect(legacyRequest?.method).toBe("POST");
      expect(legacyRequest?.headers.Cookie).toContain(
        "install_id=444444444444444444",
      );
      expect(legacyRequest?.headers.Cookie).toContain("ttreq=req-from-header");
      expect(legacyRequest?.headers["x-argus"]).toBeTruthy();
      expect(legacyRequest?.headers["x-ladon"]).toBeTruthy();
      expect(legacyRequest?.headers["x-ss-stub"]).toMatch(/^[0-9A-F]{32}$/);
      expect(
        requests.filter((request) => pathOf(request) === LEGACY_PATH),
      ).toHaveLength(1);
    } finally {
      host.restore();
    }
  });

  test("模型没有 video_list 时 GET fallback_api", async () => {
    const requests: MockRequest[] = [];
    const host = createMockHost({
      http: (request) => {
        requests.push(request);
        const path = pathOf(request);
        if (path === REGISTER_PATH) return deviceResponse();
        if (path === V5_PATHS[0]) {
          return {
            json: {
              code: 0,
              data: {
                video_model: {
                  video_list: [],
                  fallback_api: FALLBACK_API,
                },
              },
            },
          };
        }
        if (request.url === FALLBACK_API) {
          return {
            json: {
              code: 0,
              data: {
                video_list: [
                  {
                    main_url: "https://cdn.example/fallback-api.mp4",
                    quality_desc: "720P",
                    codec_type: "h264",
                    spade_a: playbackFixture.spade.keys[0].spadeA,
                  },
                ],
              },
            },
          };
        }
        return { status: 404, json: { code: 404 } };
      },
    });
    try {
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe("https://cdn.example/fallback-api.mp4");
      expect(play.drm?.keys[0]?.key).toBe(playbackFixture.spade.keys[0].key);
      const fallbackRequest = requests.find(
        (request) => request.url === FALLBACK_API,
      );
      expect(fallbackRequest?.method).toBe("GET");
      expect(fallbackRequest?.headers["User-Agent"]).toBe(
        "com.phoenix.read/73532",
      );
    } finally {
      host.restore();
    }
  });
});
