import { VERSION_NAME } from "../consts.ts";
import {
  AesV3,
  AesV3V5,
  f13BranchV5,
  f13Iv,
  hashF13,
  hashF13V5,
} from "./aes-v3.ts";
import {
  CONFIG_IV,
  CONFIG_KEY,
  MAGIC_HEX,
  SIGN_KEY,
  UNKNOWN24,
} from "./data.ts";
import {
  b64enc,
  be32,
  bytesOf,
  hex,
  le32,
  md5Bytes,
  rdLE,
  rl8,
  sm3,
  unhex,
  zeros,
} from "./primitives.ts";
import { protocolProcess, type RequestRandom } from "./runtime.ts";
import {
  V5_CHANNEL,
  V5_FIELD21,
  V5_LICENSE,
  V5_MAGIC_HEX,
  V5_OS_VERSION,
  V5_SIGN_KEY,
  V5_VERSION_NAME,
} from "./v5-data.ts";

export type PbKind = "sint" | "float" | "string" | "bytes";
export type PbValue =
  number | string | readonly number[] | null | undefined | false;
export type PbEntry = readonly [field: number, kind: PbKind, value: PbValue];

function varint(value: number): number[] {
  let v = Math.trunc(Number(value) || 0);
  if (v < 0) v >>>= 0;
  const out: number[] = [];
  while (v > 127) {
    out.push((v % 128) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}

function zigzag(value: number): number {
  const v = Math.trunc(Number(value) || 0);
  return v >= 0 ? v * 2 : -v * 2 - 1;
}

function float32le(value: number): number[] {
  let f = Number(value) || 0;
  if (f === 0) return [0, 0, 0, 0];
  const sign = f < 0 ? 1 : 0;
  f = Math.abs(f);
  let exp = Math.floor(Math.log(f) / Math.LN2);
  let mantissa = f / 2 ** exp - 1;
  exp += 127;
  if (exp <= 0) {
    exp = 0;
    mantissa = 0;
  }
  if (exp >= 255) {
    exp = 255;
    mantissa = 0;
  }
  const bits =
    (sign << 31) |
    ((exp & 255) << 23) |
    (Math.round(mantissa * 2 ** 23) & 0x7fffff);
  return [
    bits & 255,
    (bits >>> 8) & 255,
    (bits >>> 16) & 255,
    (bits >>> 24) & 255,
  ];
}

function pbField(field: number, kind: PbKind, value: PbValue): number[] {
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    value === false
  ) {
    return [];
  }
  if (kind === "sint") {
    if (value === 0) return [];
    return varint(field * 8).concat(varint(zigzag(Number(value))));
  }
  if (kind === "float") {
    const bytes =
      typeof value === "string" && /^[0-9a-fA-F]{8}$/.test(value)
        ? unhex(value)
        : float32le(Number(value));
    return varint(field * 8 + 5).concat(bytes);
  }
  if (value === 0) return [];
  const raw = kind === "string" ? bytesOf(value) : value;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return varint(field * 8 + 2).concat(varint(raw.length), raw);
}

export function pb(fields: readonly PbEntry[]): number[] {
  let out: number[] = [];
  for (const [field, kind, value] of fields) {
    out = out.concat(pbField(field, kind, value));
  }
  return out;
}

export interface MedusaProtoResult {
  proto: number[];
  querySm3: number[];
  f13: number[];
}

export function medusaProto(
  query: string,
  bodyMd5: readonly number[],
  khronos: number,
  deviceId: string,
  random: RequestRandom,
): MedusaProtoResult {
  const queryBytes = bytesOf(query);
  const querySm3 = sm3(queryBytes);
  const queryBodyHash = sm3(queryBytes.concat(bodyMd5, bytesOf("none")));
  const f13 = hashF13(querySm3, bodyMd5, le32(khronos), khronos);
  const nonce = random.processNonce || protocolProcess.processNonce;
  const started = random.processStarted || protocolProcess.processStarted;
  const versionName = random.versionName || VERSION_NAME;

  const device = pb([
    [1, "sint", 1],
    [2, "sint", 2],
    [3, "string", "8662"],
    [4, "string", deviceId],
    [5, "string", nonce],
    [6, "string", "!noperm!"],
    [7, "sint", -888888],
    [8, "sint", -888888],
    [9, "sint", 3],
    [10, "sint", -888888],
    [11, "string", "!notset!"],
    [12, "string", "Asia/Shanghai,8"],
    [13, "string", "zh_CN"],
    [14, "sint", 4],
    [16, "float", 0],
    [17, "float", 0],
    [18, "float", 0],
    [19, "float", 0],
    [20, "float", 0],
    [21, "float", 0],
    [22, "string", "16"],
    [23, "sint", 41],
    [24, "sint", 36],
    [25, "sint", started],
    [26, "sint", started],
    [27, "sint", started],
    [28, "sint", started],
    [29, "sint", -1],
    [30, "string", "25053RT47C"],
    [31, "string", "Redmi"],
    [32, "string", "25053RT47C"],
    [33, "string", "25053RT47C"],
    [34, "string", "Xiaomi"],
    [35, "string", "Redmi"],
    [36, "string", "Redmi"],
    [38, "sint", 31],
  ]);
  const report = pb([
    [1, "sint", random.reportTime || Math.floor(Date.now() / 1000)],
    [2, "sint", -2],
    [4, "sint", 200],
  ]);
  const env = pb([
    [1, "sint", random.launchTime],
    [2, "sint", 146331399],
    [3, "sint", 146331396],
    [5, "sint", 7],
    [6, "string", "v04.06.04.03-bugfix"],
    [7, "sint", random.pid],
    [12, "bytes", device],
    [13, "bytes", report],
    [14, "string", versionName],
  ]);
  const request = pb([
    [1, "sint", 111],
    [2, "sint", 10],
    [3, "sint", 694367],
    [5, "sint", 586952199],
  ]);
  const proto = pb([
    [1, "bytes", unhex(MAGIC_HEX)],
    [2, "sint", 3],
    [3, "sint", random.protoRand],
    [4, "string", "8662"],
    [5, "string", deviceId],
    [6, "string", "1588093228"],
    [7, "string", versionName],
    [8, "string", "v04.06.04-ml-android"],
    [9, "sint", 67503104],
    [10, "bytes", [0x40, 1, 0, 0, 0, 0, 0, 0]],
    [12, "sint", khronos],
    [13, "bytes", f13],
    [14, "bytes", querySm3.slice(0, 6)],
    [15, "bytes", request],
    [16, "string", nonce],
    [17, "sint", khronos],
    [19, "bytes", queryBodyHash],
    [20, "string", "none"],
    [21, "sint", 312],
    [23, "bytes", env],
    [24, "string", UNKNOWN24],
  ]);
  return { proto, querySm3, f13 };
}

export function getKeyHash(
  key: readonly number[],
  randomValue: number,
): { key: number[]; seed: number[] } {
  const toHash = key.concat(le32(randomValue), key);
  const high = (randomValue >>> 16) & 0xff;
  let d2 = (high << 11) | (randomValue >>> 24);
  d2 ^= high >> 5;
  d2 ^= high;
  return {
    key: sm3(toHash),
    seed: le32(~d2 >>> 0),
  };
}

function xmxorTwo(data: readonly number[], key: readonly number[]): number[] {
  const out = zeros(data.length);
  for (let i = 0; i < data.length; i++) {
    const pos = (i * 4) & 28;
    const d0 = key[pos];
    const d1 = key[pos + 1];
    let d2 = (rl8(data[i], 4) + d0) ^ d1;
    d2 = rl8(~d2 & 0xff, 3);
    d2 = ((d2 + d1) & 0xff) ^ d0;
    out[data.length - 1 - i] = ~d2 & 0xff;
  }
  return out;
}

export function xmxor(
  data: readonly number[],
  key: readonly number[],
): number[] {
  const v = xmxorTwo(data, key);
  const n = v.length;
  const lastFlag = v[n - 1] ^ v[n - 2];
  const data0 = v[0];
  v[0] = (~lastFlag + v[0]) & 0xff;
  v[1] = ((v[0] ^ v[n - 1] ^ 254) + v[1]) & 0xff;
  v[2] = (v[2] + ((lastFlag - data0) ^ rl8(v[1], 3) ^ 2)) & 0xff;
  for (let i = 0; i < n - 4; i++) {
    const temp = rl8(v[i + 2], 3) ^ v[i + 1] ^ (i + 3);
    v[i + 3] = (~temp + v[i + 3]) & 0xff;
  }
  v[n - 1] ^= v[n - 2];
  let sum = 0;
  for (let i = 1; i < n; i++) sum += v[i];
  v[0] = ((v[0] ^ v[1]) + sum) & 0xff;
  return v;
}

export function genMedusa(
  query: string,
  bodyMd5: readonly number[],
  khronos: number,
  deviceId: string,
  random: RequestRandom,
): string {
  const proto = medusaProto(query, bodyMd5, khronos, deviceId, random);
  const keyHash = getKeyHash(SIGN_KEY, random.hashRand);
  let mixed = [0x40, 1, 0, 0, 0, 0, 0, 0]
    .concat(xmxor(proto.proto, keyHash.key))
    .reverse();
  for (let i = 0; i < mixed.length; i++) {
    mixed[i] ^= keyHash.seed[~i & 3];
  }
  const hashBytes = le32(random.hashRand);
  const checkBit =
    (((proto.querySm3[0] & 63) << 14) |
      0x18000001 |
      ((proto.f13[0] & 63) << 8)) >>>
    0;
  mixed = [0x35].concat(
    le32(random.xmRand),
    le32(checkBit),
    mixed,
    hashBytes.slice(2),
  );
  mixed = new AesV3(CONFIG_KEY, khronos).encrypt(mixed, CONFIG_IV);
  const version = unhex(`03000000${MAGIC_HEX}`);
  let prefix: number[] = [];
  for (let i = 0; i < 20; i += 4) {
    prefix = prefix.concat(le32((rdLE(version, i) ^ khronos) >>> 0));
  }
  return b64enc(prefix.concat(hashBytes.slice(0, 2), [0, 1], mixed));
}

const M64 = (1n << 64n) - 1n;

function rd64(bytes: readonly number[], index: number): bigint {
  let value = 0n;
  for (let i = 7; i >= 0; i--) {
    value = (value << 8n) | BigInt(bytes[index + i]);
  }
  return value;
}

function wr64(value: bigint): number[] {
  const out: number[] = [];
  let v = value;
  for (let i = 0; i < 8; i++) {
    out.push(Number(v & 255n));
    v >>= 8n;
  }
  return out;
}

function ror64(value: bigint, count: number): bigint {
  const shift = BigInt(count % 64);
  return ((value >> shift) | (value << (64n - shift))) & M64;
}

export function helios(khronos: number, randomValue: number): string {
  const keys = bytesOf(
    hex(md5Bytes(le32(randomValue).concat(bytesOf("8662")))),
  );
  const table: bigint[] = [rd64(keys, 0)];
  let words = [rd64(keys, 0), rd64(keys, 8), rd64(keys, 16), rd64(keys, 24)];
  let first = words[0];
  let second = words[1];
  words = words.slice(2);
  for (let index = 0; index < 0x22; index++) {
    let v = (ror64(second, 8) + first) & M64;
    v ^= BigInt(index);
    words.push(v);
    v = (v ^ ror64(first, 61)) & M64;
    table.push(v);
    first = v;
    second = words.shift() as bigint;
  }
  const raw = bytesOf(`${khronos}-1588093228-8662`);
  const pad = 16 - (raw.length % 16);
  for (let i = 0; i < pad; i++) raw.push(pad);
  let out: number[] = [];
  for (let offset = 0; offset < raw.length; offset += 16) {
    let left = rd64(raw, offset);
    let right = rd64(raw, offset + 8);
    for (let index = 0; index < 0x22; index++) {
      right = (table[index] ^ ((left + ror64(right, 8)) & M64)) & M64;
      left = (right ^ ror64(left, 61)) & M64;
    }
    out = out.concat(wr64(left), wr64(right));
  }
  return b64enc(le32(randomValue).concat(out));
}

export function xgRc4(
  data: readonly number[],
  key: readonly number[],
): number[] {
  const table = Array.from({ length: 256 }, (_, index) => index);
  let i = 0;
  let j = 0;
  for (i = 0; i < 256; i++) {
    j = (j + table[i] + key[i % key.length]) % 256;
    table[i] = table[j];
  }
  i = 0;
  j = 0;
  const out: number[] = [];
  for (let index = 0; index < data.length; index++) {
    i = (i + 1) & 0xff;
    const x = table[i];
    j = (j + x) & 0xff;
    const y = table[j];
    table[i] = y;
    out.push(data[index] ^ table[(y + y) & 0xff]);
  }
  return out;
}

function reverseBits(value: number): number {
  let result = 0;
  for (let i = 0; i < 8; i++) {
    result = (result << 1) | ((value >> i) & 1);
  }
  return result;
}

export function gorgon(
  bodyMd5: readonly number[],
  query: string,
  khronos: number,
  xgRand: number,
): string {
  const data = md5Bytes(bytesOf(query))
    .slice(0, 4)
    .concat(bodyMd5.slice(0, 4), [0, 0, 0, 0], le32(67503104), be32(khronos));
  const key = [
    0x4a,
    0x40,
    0x16,
    (xgRand >> 8) & 0xff,
    0x47,
    0x6c,
    1,
    xgRand & 0xff,
  ];
  const res = xgRc4(data, key);
  for (let i = 0; i < res.length; i++) {
    const v = ((res[i] >> 4) | (res[i] << 4)) & 0xff;
    const following = i + 1 < res.length ? res[i + 1] : res[0];
    res[i] = ~(reverseBits(following ^ v) ^ 20) & 0xff;
  }
  return hex(
    [0x84, 0x04, xgRand & 0xff, (xgRand >> 8) & 0xff, 0x40, 0x01].concat(res),
  );
}

export interface V5Random {
  nowMs?: number;
  protoRand: number;
  hashRand: number;
  xmRand: number;
  heliosRand: number;
  launchTime?: number;
  pid?: number;
  nonce?: string;
  started?: number;
}

export interface V5Who {
  device_id: string;
  iid?: string;
  cdid?: string;
  device_brand?: string;
  device_type?: string;
  os_version?: string;
  channel?: string;
  version_name?: string;
}

export function v5DeviceToken(nonce: string | undefined): string {
  const value = String(nonce || "");
  if (value.length === 25 && value.charAt(0) === "A") return value;
  return `A${value}AAAAAAAAAAAAAAAAAAAAAAAA`.slice(0, 25);
}

export function xmxorV5(
  data: readonly number[],
  key: readonly number[],
): number[] {
  const n = data.length;
  const out = zeros(n);
  for (let i = 0; i < n; i++) {
    const at = (i * 4) & 28;
    const d0 = key[at];
    const d1 = key[at + 1];
    let d2 = (rl8(data[i], 4) + d0) & 0xffffffff;
    d2 = ~d2 ^ d1;
    d2 = rl8(d2 & 0xff, 3);
    d2 = (d2 + d1) & 0xff;
    d2 ^= d0;
    out[n - 1 - i] = ~d2 & 0xff;
  }
  const last = out[n - 1] ^ out[n - 2];
  const first = out[0];
  out[0] = (~last + first) & 0xff;
  out[1] = ((out[0] ^ out[n - 1] ^ 254) + out[1]) & 0xff;
  out[2] = (out[2] + ((last - first) ^ rl8(out[1], 3) ^ 2)) & 0xff;
  for (let i = 0; i < n - 4; i++) {
    const temp = rl8(out[i + 2], 3) ^ out[i + 1] ^ (i + 3);
    out[i + 3] = (~temp + out[i + 3]) & 0xff;
  }
  out[n - 1] = (out[n - 1] ^ out[n - 2]) & 0xff;
  let sum = 0;
  for (let i = 1; i < n; i++) sum += out[i];
  out[0] = ((out[0] ^ out[1]) + sum) & 0xff;
  return out;
}

export function medusaV5(
  query: string,
  bodyBytes: readonly number[],
  khronos: number,
  who: V5Who,
  random: V5Random,
): string {
  const queryBytes = bytesOf(query);
  const querySm3 = sm3(queryBytes);
  const bodyMd5 = bodyBytes.length ? md5Bytes(bodyBytes) : zeros(16);
  const f13 = hashF13V5(querySm3, bodyMd5, le32(khronos), khronos);
  const flags = zeros(8);
  const token = v5DeviceToken(random.nonce || protocolProcess.processNonce);
  const started = random.started || protocolProcess.processStarted;
  const nowMs = random.nowMs || Date.now();
  const brand = who.device_brand || "HONOR";
  const type = who.device_type || "25053RT47C";
  const osVersion = who.os_version || V5_OS_VERSION;
  const versionName = who.version_name || V5_VERSION_NAME;
  const launch = random.launchTime || randomIntValue(100, 120);
  const pid = random.pid || randomIntValue(10001, 12000);
  const deviceInfo = pb([
    [1, "sint", 1],
    [2, "sint", 2],
    [3, "string", "8662"],
    [4, "string", String(who.device_id)],
    [5, "string", token],
    [6, "string", "!noperm!"],
    [7, "sint", -888888],
    [8, "sint", -888888],
    [9, "sint", 3],
    [10, "sint", -888888],
    [11, "string", "!notset!"],
    [12, "string", "Asia/Shanghai,8"],
    [13, "string", "zh_CN"],
    [14, "sint", 4],
    [16, "float", 0],
    [17, "float", 0],
    [18, "float", 0],
    [19, "float", 0],
    [20, "float", 0],
    [21, "float", 0],
    [22, "string", osVersion],
    [23, "sint", 41],
    [24, "sint", 36],
    [25, "sint", started],
    [26, "sint", started],
    [27, "sint", started],
    [28, "sint", nowMs],
    [29, "sint", -1],
    [30, "string", type],
    [31, "string", brand],
    [32, "string", type],
    [33, "string", type],
    [34, "string", brand],
    [35, "string", brand],
    [36, "string", brand],
    [38, "sint", 31],
  ]);
  const env = pb([
    [1, "sint", launch],
    [2, "sint", 247235599],
    [3, "sint", 247235596],
    [5, "sint", 7],
    [6, "string", "v04.10.03.04-bugfix"],
    [7, "sint", pid],
    [8, "string", who.channel || V5_CHANNEL],
    [12, "bytes", deviceInfo],
    [
      13,
      "bytes",
      pb([
        [1, "sint", khronos],
        [2, "sint", -2],
        [4, "sint", 200],
      ]),
    ],
    [14, "string", versionName],
  ]);
  const message = pb([
    [1, "bytes", unhex(V5_MAGIC_HEX)],
    [2, "sint", 5],
    [3, "sint", random.protoRand >>> 0],
    [4, "string", "8662"],
    [5, "string", String(who.device_id)],
    [6, "string", V5_LICENSE],
    [7, "string", versionName],
    [8, "string", "v04.10.03-ml-android"],
    [9, "sint", 0x040a0300],
    [10, "bytes", flags],
    [12, "sint", khronos],
    [13, "bytes", f13],
    [14, "bytes", querySm3.slice(0, 6)],
    [
      15,
      "bytes",
      pb([
        [1, "sint", 305],
        [2, "sint", 4],
        [3, "sint", 694367],
        [5, "sint", 1621072674],
      ]),
    ],
    [16, "string", token],
    [17, "sint", khronos],
    [20, "string", "none"],
    [21, "sint", V5_FIELD21],
    [23, "bytes", env],
    [
      24,
      "string",
      '{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}',
    ],
  ]);
  const nonce = random.xmRand >>> 0;
  const hash = sm3(V5_SIGN_KEY.concat(le32(nonce), V5_SIGN_KEY));
  const high = (nonce >>> 16) & 0xff;
  const seed = le32(
    ~(((high << 11) | (nonce >>> 24)) ^ (high >>> 5) ^ high) >>> 0,
  );
  const transformed = flags.concat(xmxorV5(message, hash)).reverse();
  for (let i = 0; i < transformed.length; i++) {
    transformed[i] = (transformed[i] ^ seed[~i & 3]) & 0xff;
  }
  const check =
    (0x18000001 | ((querySm3[0] & 63) << 14) | ((f13[0] & 63) << 8)) >>> 0;
  const packed = [0xca].concat(
    le32(random.hashRand >>> 0),
    le32(check),
    transformed,
    [(nonce >>> 16) & 0xff, (nonce >>> 24) & 0xff],
  );
  const cipher = new AesV3V5(
    md5Bytes(V5_SIGN_KEY.slice(0, 16)),
    khronos,
  ).encrypt(packed, md5Bytes(V5_SIGN_KEY.slice(16, 32)));
  const prefix = le32(5).concat(unhex(V5_MAGIC_HEX));
  const tsBytes = le32(khronos);
  for (let i = 0; i < prefix.length; i++) {
    prefix[i] = (prefix[i] ^ tsBytes[i & 3]) & 0xff;
  }
  return b64enc(
    prefix.concat([nonce & 0xff, (nonce >>> 8) & 0xff, 0, 1], cipher),
  );
}

function randomIntValue(low: number, high: number): number {
  return low + Math.floor(Math.random() * (high - low + 1));
}

export function heliosV5(khronos: number, randomValue: number): string {
  const keys = bytesOf(
    hex(md5Bytes(le32(randomValue).concat(bytesOf("8662")))),
  );
  const table: bigint[] = [rd64(keys, 0)];
  let words = [rd64(keys, 0), rd64(keys, 8), rd64(keys, 16), rd64(keys, 24)];
  let first = words[0];
  let second = words[1];
  words = words.slice(2);
  for (let index = 0; index < 0x22; index++) {
    let value = (ror64(second, 8) + first) & M64;
    value ^= BigInt(index);
    words.push(value);
    value = (value ^ ror64(first, 61)) & M64;
    table.push(value);
    first = value;
    second = words.shift() as bigint;
  }
  const raw = bytesOf(`${khronos}-${V5_LICENSE}-8662`);
  const pad = 16 - (raw.length % 16);
  for (let i = 0; i < pad; i++) raw.push(pad);
  let out: number[] = [];
  for (let offset = 0; offset < raw.length; offset += 16) {
    let left = rd64(raw, offset);
    let right = rd64(raw, offset + 8);
    for (let index = 0; index < 0x22; index++) {
      right = (table[index] ^ ((left + ror64(right, 8)) & M64)) & M64;
      left = (right ^ ror64(left, 61)) & M64;
    }
    out = out.concat(wr64(left), wr64(right));
  }
  return b64enc(le32(randomValue).concat(out));
}

export function branchOfQueryV5(
  query: string,
  bodyBytes: readonly number[] | null,
  khronos: number,
): number {
  const bodyMd5 = bodyBytes?.length ? md5Bytes(bodyBytes) : zeros(16);
  return f13BranchV5(f13Iv(sm3(bytesOf(query)), bodyMd5, le32(khronos)));
}
