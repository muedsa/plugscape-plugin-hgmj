import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMockHost } from "@plugscape/testing";
import { describe, expect, test } from "vitest";
import { buildV5ModelRequest } from "../src/api/video-model.ts";
import { decryptSpadeUrl, deriveContentKey } from "../src/media.ts";
import { AesV3V5, hashF13V5 } from "../src/protocol/aes-v3.ts";
import { argusSign, ladonEncrypt } from "../src/protocol/argus.ts";
import { bytesOf, hex, unhex } from "../src/protocol/primitives.ts";
import {
  branchOfQueryV5,
  heliosV5,
  medusaV5,
  type V5Random,
  type V5Who,
  xmxorV5,
} from "../src/protocol/signing.ts";
import { V5_PATHS } from "../src/protocol/v5-data.ts";

interface PlaybackFixture {
  aesV3V5: Array<{
    khronos: number;
    key: string;
    data: string;
    iv: string;
    expected: string;
  }>;
  hashF13V5: {
    query: string;
    body: string;
    khronos: number;
    querySm3: string;
    bodyMd5: string;
    tsBytes: string;
    expected: string;
    branchOfQuery: number;
  };
  xmxorV5: { data: string; key: string; expected: string };
  v5Signing: {
    query: string;
    body: string;
    khronos: number;
    who: V5Who;
    random: V5Random;
    medusa: string;
    helios: string;
  };
  legacy: {
    query: string;
    stubHex: string;
    khronos: number;
    aid: number;
    license: number;
    deviceId: string;
    installId: string;
    argusRandField: number;
    argus: string;
    ladon: string;
  };
  spade: {
    keys: Array<{ key: string; spadeA: string }>;
    decrypt: { value: string; keySeedB64: string; expectedUrl: string };
  };
}

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/playback-vectors.json", import.meta.url),
    "utf8",
  ),
) as PlaybackFixture;

describe("取流协议与源快照一致", () => {
  test("AesV3V5 四种 khronos 选择器", () => {
    expect(fixture.aesV3V5).toHaveLength(4);
    for (const vector of fixture.aesV3V5) {
      const encrypted = new AesV3V5(unhex(vector.key), vector.khronos).encrypt(
        unhex(vector.data),
        unhex(vector.iv),
      );
      expect(hex(encrypted)).toBe(vector.expected);
    }
  });

  test("F13 v5、xmxor、Medusa v5 与 Helios v5", () => {
    const hash = fixture.hashF13V5;
    const querySm3 = unhex(hash.querySm3);
    const bodyMd5 = unhex(hash.bodyMd5);
    const tsBytes = unhex(hash.tsBytes);
    expect(hex(hashF13V5(querySm3, bodyMd5, tsBytes, hash.khronos))).toBe(
      hash.expected,
    );
    expect(branchOfQueryV5(hash.query, bytesOf(hash.body), hash.khronos)).toBe(
      hash.branchOfQuery,
    );
    expect(
      hex(xmxorV5(unhex(fixture.xmxorV5.data), unhex(fixture.xmxorV5.key))),
    ).toBe(fixture.xmxorV5.expected);

    const signing = fixture.v5Signing;
    expect(
      medusaV5(
        signing.query,
        bytesOf(signing.body),
        signing.khronos,
        signing.who,
        signing.random,
      ),
    ).toBe(signing.medusa);
    expect(heliosV5(signing.khronos, signing.random.heliosRand)).toBe(
      signing.helios,
    );
  });

  test("Legacy Argus/Ladon 使用宿主 AES 后与源快照一致", async () => {
    const host = createMockHost();
    try {
      const legacy = fixture.legacy;
      expect(
        await argusSign(
          legacy.query,
          legacy.stubHex,
          legacy.khronos,
          legacy.aid,
          legacy.license,
          legacy.deviceId,
          legacy.installId,
          legacy.argusRandField,
        ),
      ).toBe(legacy.argus);
      expect(
        ladonEncrypt(legacy.khronos, legacy.license, legacy.aid, [1, 2, 3, 4]),
      ).toBe(legacy.ladon);
    } finally {
      host.restore();
    }
  });

  test("spade_a 推导内容密钥并用宿主 AES 解出 spade URL", async () => {
    for (const item of fixture.spade.keys) {
      expect(deriveContentKey(item.spadeA)).toBe(item.key);
    }
    const host = createMockHost();
    try {
      const { value, keySeedB64, expectedUrl } = fixture.spade.decrypt;
      expect(await decryptSpadeUrl(value, keySeedB64)).toBe(expectedUrl);
    } finally {
      host.restore();
    }
  });

  test("spade 密钥材料异常会抛 PARSE，不返回假密钥", () => {
    expect(() => deriveContentKey("AA==")).toThrowError(
      expect.objectContaining({ code: "PARSE" }),
    );
  });

  test("v5 取流请求路径与 body 形态对应（后两条用 preload body）", async () => {
    const host = createMockHost();
    try {
      const identity = {
        deviceId: "123456789012345678",
        iid: "987654321098765432",
        cdid: "test-cdid",
        cookie: "install_id=987654321098765432",
      };
      for (const [index, path] of V5_PATHS.entries()) {
        const request = await buildV5ModelRequest(
          "500001",
          identity,
          Date.now(),
          path,
        );
        expect(new URL(request.url).pathname).toBe(path);
        expect(request.headers["Content-Encoding"]).toBe("gzip");
        const body = JSON.parse(
          gunzipSync(Buffer.from(request.body)).toString("utf8"),
        ) as Record<string, unknown>;
        if (index === 0) {
          expect(body.video_id).toBe("500001");
          expect(body.source).toBe(4);
        } else {
          expect(body.dr_scene).toBe("preload");
          expect(body.video_id).toBeUndefined();
        }
      }
    } finally {
      host.restore();
    }
  });
});
