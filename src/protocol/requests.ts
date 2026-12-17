import {
  APP_UA,
  DEVICE_BRAND,
  DEVICE_MODEL,
  VERSION_CODE,
  VERSION_NAME,
} from "../consts.ts";
import { f13Branch, f13Iv } from "./aes-v3.ts";
import {
  b64enc,
  be32,
  bytesOf,
  hex,
  le32,
  md5Bytes,
  sm3,
  zeros,
} from "./primitives.ts";
import type { RequestRandom } from "./runtime.ts";
import { genMedusa, gorgon, helios } from "./signing.ts";

export interface DeviceIds {
  did: string;
  iid: string;
}

export function encodeParam(value: unknown): string {
  return encodeURIComponent(String(value)).replace(
    /[!'()]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function urlEncode(params: Record<string, string>): string {
  const parts: string[] = [];
  for (const key of Object.keys(params)) {
    parts.push(`${encodeParam(key)}=${encodeParam(params[key])}`);
  }
  return parts.join("&");
}

export function commonParams(
  ids: DeviceIds,
  nowMs: number,
): Record<string, string> {
  return {
    iid: ids.iid,
    device_id: ids.did,
    ac: "wifi",
    channel: "update_64",
    aid: "8662",
    app_name: "novelread",
    version_code: VERSION_CODE,
    version_name: VERSION_NAME,
    device_platform: "android",
    os: "android",
    ssmix: "a",
    device_type: DEVICE_MODEL,
    device_brand: DEVICE_BRAND,
    language: "zh",
    os_api: "36",
    os_version: "16",
    manifest_version_code: VERSION_CODE,
    resolution: "1280*2772",
    dpi: "520",
    update_version_code: VERSION_CODE,
    host_abi: "arm64-v8a",
    dragon_device_type: "phone",
    pv_player: VERSION_CODE,
    compliance_status: "0",
    need_personal_recommend: "1",
    player_so_load: "1",
    is_android_pad_screen: "0",
    ts: String(Math.floor(nowMs / 1000)),
    _rticket: String(nowMs),
  };
}

function pickKhronos(
  querySm3: readonly number[],
  bodyMd5: readonly number[],
  base: number,
): number {
  for (let k = 0; k < 16; k++) {
    const khronos = base - k;
    if (f13Branch(f13Iv(querySm3, bodyMd5, le32(khronos))) !== 1) {
      return khronos;
    }
  }
  return base;
}

export function branchOfQuery(
  query: string,
  body: string | readonly number[] | null,
  khronos: number,
): number {
  const bodyBytes = !body
    ? null
    : typeof body === "string"
      ? bytesOf(body)
      : body;
  const bodyMd5 = bodyBytes ? md5Bytes(bodyBytes) : zeros(16);
  return f13Branch(f13Iv(sm3(bytesOf(query)), bodyMd5, le32(khronos)));
}

export function buildSignedHeaders(
  query: string,
  body: string,
  ids: DeviceIds,
  random: RequestRandom,
  isGet: boolean,
): Record<string, string> {
  const nowMs = random.nowMs;
  const hasBody = !isGet && body != null && String(body).length > 0;
  const bodyMd5 = hasBody ? md5Bytes(bytesOf(body)) : zeros(16);
  const khronos = pickKhronos(
    sm3(bytesOf(query)),
    bodyMd5,
    Math.floor(nowMs / 1000),
  );
  const headers: Record<string, string> = {
    "User-Agent": APP_UA,
    Accept: "application/json; charset=utf-8,application/x-protobuf",
    "x-xs-from-web": "0",
    "x-ss-req-ticket": String(nowMs),
    "x-tt-request-tag": "t=0;n=0",
    "sdk-version": "2",
    "passport-sdk-version": isGet ? "6031190" : "50561",
    "x-vc-bdturing-sdk-version": "3.7.2.cn",
    "x-ladon": b64enc(be32(khronos)),
    "x-khronos": String(khronos),
    "x-argus": b64enc(le32(khronos)),
    "x-gorgon": gorgon(bodyMd5, query, khronos, random.xgRand),
    "x-helios": helios(khronos, random.heliosRand),
    "x-medusa": genMedusa(query, bodyMd5, khronos, ids.did, random),
  };
  if (hasBody) {
    headers["Content-Type"] = "application/json; charset=UTF-8";
    headers["x-ss-stub"] = hex(bodyMd5).toUpperCase();
  }
  return headers;
}
