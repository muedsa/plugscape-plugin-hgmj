import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { AesV3, f13Branch, f13Iv, hashF13 } from "../src/protocol/aes-v3.ts";
import { CONFIG_KEY } from "../src/protocol/data.ts";
import {
  bytesOf,
  hex,
  md5Bytes,
  sm3,
  unhex,
} from "../src/protocol/primitives.ts";
import {
  branchOfQuery,
  buildSignedHeaders,
  commonParams,
  urlEncode,
} from "../src/protocol/requests.ts";
import type { RequestRandom } from "../src/protocol/runtime.ts";
import { genMedusa, gorgon, helios } from "../src/protocol/signing.ts";

interface ProtocolFixture {
  texts: Array<{ text: string; sm3: string; md5: string }>;
  commonParams: {
    ids: { did: string; iid: string };
    nowMs: number;
    expected: Record<string, string>;
    extraParams: Record<string, string>;
    query: string;
  };
  signedHeaders: {
    query: string;
    body: string;
    ids: { did: string; iid: string };
    random: RequestRandom;
    isGet: boolean;
    expected: Record<string, string>;
  };
  core: {
    query: string;
    body: string;
    khronos: number;
    querySm3: string;
    bodyMd5: string;
    tsBytes: string;
    f13: string;
    f13Branch: number;
    branchOfQuery: number;
    gorgon: string;
    helios: string;
    medusa: string;
  };
  branchVectors: Array<{
    khronos: number;
    branch: number;
    querySm3: string;
    bodyMd5: string;
    tsBytes: string;
    expected: string;
  }>;
  aesVectors: Array<{
    khronos: number;
    data: string;
    iv: string;
    expected: string;
  }>;
}

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/protocol-vectors.json", import.meta.url),
    "utf8",
  ),
) as ProtocolFixture;

describe("协议原语与参考快照一致", () => {
  test("SM3 与 MD5 固定输入", () => {
    for (const vector of fixture.texts) {
      const bytes = bytesOf(vector.text);
      expect(hex(sm3(bytes))).toBe(vector.sm3);
      expect(hex(md5Bytes(bytes))).toBe(vector.md5);
    }
  });

  test("公共参数、查询串与通用签名头", () => {
    const params = commonParams(
      fixture.commonParams.ids,
      fixture.commonParams.nowMs,
    );
    expect(params).toEqual(fixture.commonParams.expected);
    expect(urlEncode({ ...params, ...fixture.commonParams.extraParams })).toBe(
      fixture.commonParams.query,
    );

    const headers = buildSignedHeaders(
      fixture.signedHeaders.query,
      fixture.signedHeaders.body,
      fixture.signedHeaders.ids,
      fixture.signedHeaders.random,
      fixture.signedHeaders.isGet,
    );
    expect(headers).toEqual(fixture.signedHeaders.expected);
  });

  test("F13 分支与取流前的通用签名摘要", () => {
    const core = fixture.core;
    const querySm3 = unhex(core.querySm3);
    const bodyMd5 = unhex(core.bodyMd5);
    const tsBytes = unhex(core.tsBytes);
    expect(hex(hashF13(querySm3, bodyMd5, tsBytes, core.khronos))).toBe(
      core.f13,
    );
    expect(f13Branch(f13Iv(querySm3, bodyMd5, tsBytes))).toBe(core.f13Branch);
    expect(branchOfQuery(core.query, core.body, core.khronos)).toBe(
      core.branchOfQuery,
    );
    expect(
      gorgon(
        bodyMd5,
        core.query,
        core.khronos,
        fixture.signedHeaders.random.xgRand,
      ),
    ).toBe(core.gorgon);
    expect(helios(core.khronos, fixture.signedHeaders.random.heliosRand)).toBe(
      core.helios,
    );
    expect(
      genMedusa(
        core.query,
        bodyMd5,
        core.khronos,
        fixture.signedHeaders.ids.did,
        fixture.signedHeaders.random,
      ),
    ).toBe(core.medusa);
  });

  test("F13 三个分支均有黄金向量", () => {
    expect(fixture.branchVectors.map((vector) => vector.branch)).toEqual([
      0, 1, 2,
    ]);
    for (const vector of fixture.branchVectors) {
      const querySm3 = unhex(vector.querySm3);
      const bodyMd5 = unhex(vector.bodyMd5);
      const tsBytes = unhex(vector.tsBytes);
      expect(f13Branch(f13Iv(querySm3, bodyMd5, tsBytes))).toBe(vector.branch);
      expect(hex(hashF13(querySm3, bodyMd5, tsBytes, vector.khronos))).toBe(
        vector.expected,
      );
    }
  });

  test("AesV3 四种 khronos 选择器", () => {
    expect(fixture.aesVectors).toHaveLength(4);
    for (const vector of fixture.aesVectors) {
      const encrypted = new AesV3(CONFIG_KEY, vector.khronos).encrypt(
        unhex(vector.data),
        unhex(vector.iv),
      );
      expect(hex(encrypted)).toBe(vector.expected);
    }
  });
});
