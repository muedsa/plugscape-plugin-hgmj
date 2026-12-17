import { crypto as hostCrypto } from "@plugscape/sdk";
import {
  b64enc,
  bytesOf,
  hex,
  md5Bytes,
  sm3,
  unhex,
  zeros,
} from "./primitives.ts";
import { randomInt } from "./runtime.ts";

const ARGUS_SIGN_KEY = unhex(
  "fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304",
);
const ARGUS_AES_KEY = unhex("d31e3718288a1027baab59f146a09a9c");
const ARGUS_AES_IV = unhex("ea180a0336ed352fcd24e4d50018ae54");
const ARGUS_MAGIC8 = [0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff];
const ARGUS_TAIL9 = [0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54];
export const ARGUS_LICENSE = 1611921764;

const MASK64 = (1n << 64n) - 1n;

function u64(value: number | bigint): bigint {
  if (typeof value === "bigint") return value & MASK64;
  if (typeof value === "number") {
    return BigInt(value < 0 ? value >>> 0 : value) & MASK64;
  }
  return BigInt(value || 0) & MASK64;
}

function u64xor(left: bigint, right: bigint): bigint {
  return (left ^ right) & MASK64;
}

function u64add(left: bigint, right: bigint): bigint {
  return (left + right) & MASK64;
}

function u64not(value: bigint): bigint {
  return ~value & MASK64;
}

function u64rol(value: bigint, count: number): bigint {
  const n = count & 63;
  if (n === 0) return value & MASK64;
  return ((value << BigInt(n)) | (value >> BigInt(64 - n))) & MASK64;
}

function u64ror(value: bigint, count: number): bigint {
  return u64rol(value, (64 - (count & 63)) & 63);
}

function u64fromBytes(bytes: readonly number[], index: number): bigint {
  const lo =
    (bytes[index] |
      (bytes[index + 1] << 8) |
      (bytes[index + 2] << 16) |
      (bytes[index + 3] << 24)) >>>
    0;
  const hi =
    (bytes[index + 4] |
      (bytes[index + 5] << 8) |
      (bytes[index + 6] << 16) |
      (bytes[index + 7] << 24)) >>>
    0;
  return (BigInt(hi) << 32n) | BigInt(lo);
}

function u64toBytes(value: bigint): number[] {
  const lo = Number(value & 0xffffffffn);
  const hi = Number((value >> 32n) & 0xffffffffn);
  return [
    lo & 255,
    (lo >>> 8) & 255,
    (lo >>> 16) & 255,
    (lo >>> 24) & 255,
    hi & 255,
    (hi >>> 8) & 255,
    (hi >>> 16) & 255,
    (hi >>> 24) & 255,
  ];
}

const SIMON_Z_BITS: number[] = (() => {
  const bits: number[] = [];
  const lo = 0x046d678b;
  const hi = 0x3dc94c3a;
  for (let i = 0; i < 32; i++) bits.push((lo >>> i) & 1);
  for (let i = 0; i < 30; i++) bits.push((hi >>> i) & 1);
  return bits;
})();

function simonKeyExpansion(
  k0: bigint,
  k1: bigint,
  k2: bigint,
  k3: bigint,
): bigint[] {
  const key = [k0, k1, k2, k3];
  for (let i = 4; i < 72; i++) {
    let tmp = u64ror(key[i - 1], 3);
    tmp = u64xor(tmp, key[i - 3]);
    tmp = u64xor(tmp, u64ror(tmp, 1));
    const bit = SIMON_Z_BITS[(i - 4) % 62];
    key.push(u64xor(u64xor(u64xor(u64not(key[i - 4]), tmp), u64(bit)), u64(3)));
  }
  return key;
}

function simonEncryptBlock(
  x: bigint,
  x1: bigint,
  key: readonly bigint[],
): [bigint, bigint] {
  let left = x;
  let right = x1;
  for (let round = 0; round < 72; round++) {
    const tmp = right;
    const f = u64rol(right, 1) & u64rol(right, 8) & MASK64;
    right = u64xor(u64xor(u64xor(left, f), u64rol(right, 2)), key[round]);
    left = tmp;
  }
  return [left, right];
}

function simonEncryptPadded(protobuf: readonly number[]): number[] {
  const key = simonKeyExpansion(
    u64fromBytes(ARGUS_SIGN_KEY, 0),
    u64fromBytes(ARGUS_SIGN_KEY, 8),
    u64fromBytes(ARGUS_SIGN_KEY, 16),
    u64fromBytes(ARGUS_SIGN_KEY, 24),
  );
  let out: number[] = [];
  for (let i = 0; i + 15 < protobuf.length; i += 16) {
    const ct = simonEncryptBlock(
      u64fromBytes(protobuf, i),
      u64fromBytes(protobuf, i + 8),
      key,
    );
    out = out.concat(u64toBytes(ct[0]), u64toBytes(ct[1]));
  }
  return out;
}

class PbWriter {
  private readonly fields: Array<
    | { tag: number; type: 0; v: number }
    | { tag: number; type: 2; data: number[] }
  > = [];

  putVarint(index: number, value: number): this {
    this.fields.push({ tag: index, type: 0, v: value >>> 0 });
    return this;
  }

  putBytes(index: number, data: readonly number[]): this {
    this.fields.push({ tag: index, type: 2, data: data.slice() });
    return this;
  }

  putUtf8(index: number, value: string): this {
    return this.putBytes(index, bytesOf(value));
  }

  putProtobuf(index: number, nested: PbWriter): this {
    return this.putBytes(index, nested.toBuf());
  }

  toBuf(): number[] {
    const out: number[] = [];
    const writeVarint = (value: number): void => {
      let n = value >>> 0;
      while (n >= 128) {
        out.push((n & 127) | 128);
        n >>>= 7;
      }
      out.push(n & 127);
    };
    for (const field of this.fields) {
      writeVarint((field.tag << 3) | field.type);
      if (field.type === 0) {
        writeVarint(field.v);
      } else {
        writeVarint(field.data.length);
        for (const value of field.data) out.push(value);
      }
    }
    return out;
  }
}

function pkcs7Align(bytes: number[]): number[] {
  let pad = 16 - (bytes.length % 16);
  if (pad === 0) pad = 16;
  for (let i = 0; i < pad; i++) bytes.push(pad);
  return bytes;
}

async function aesCbcEncryptNoPad(
  data: readonly number[],
  key: readonly number[],
  iv: readonly number[],
): Promise<number[]> {
  const encrypted = await hostCrypto.encrypt(
    {
      name: "AES-CBC",
      iv: Uint8Array.from(iv),
      padding: "none",
    },
    Uint8Array.from(key),
    Uint8Array.from(data),
  );
  return Array.from(encrypted);
}

function argusBodyHash(stubHex: string): number[] {
  if (!stubHex) return sm3(zeros(16)).slice(0, 6);
  try {
    return sm3(unhex(stubHex)).slice(0, 6);
  } catch {
    return sm3([]).slice(0, 6);
  }
}

function argusQueryHash(query: string): number[] {
  if (!query) return sm3(zeros(16)).slice(0, 6);
  return sm3(bytesOf(query)).slice(0, 6);
}

function queryParamGet(query: string, name: string): string {
  const parts = String(query || "").split("&");
  for (const part of parts) {
    const eq = part.indexOf("=");
    let key = eq < 0 ? part : part.substring(0, eq);
    try {
      key = decodeURIComponent(key.replace(/\+/g, " "));
    } catch {
      // 保持原值。
    }
    if (key === name) {
      const value = eq < 0 ? "" : part.substring(eq + 1);
      try {
        return decodeURIComponent(value.replace(/\+/g, " "));
      } catch {
        return value;
      }
    }
  }
  return "";
}

export async function argusSign(
  query: string,
  stubHex: string,
  ts: number,
  aid: number,
  licenseId: number,
  deviceId: string,
  installId: string,
  randField: number,
): Promise<string> {
  const bean = new PbWriter();
  bean.putVarint(1, 1077940818);
  bean.putVarint(2, 2);
  bean.putVarint(3, randField >>> 0);
  bean.putUtf8(4, String(aid || 1967));
  bean.putUtf8(5, String(deviceId || ""));
  bean.putUtf8(6, String(licenseId || ARGUS_LICENSE));
  bean.putUtf8(7, queryParamGet(query, "version_name") || "");
  bean.putUtf8(8, "v04.04.05-ov-android");
  bean.putVarint(9, 134744640);
  bean.putBytes(10, zeros(8));
  bean.putVarint(11, 0);
  bean.putVarint(12, (ts << 1) >>> 0);
  bean.putBytes(13, argusBodyHash(stubHex));
  bean.putBytes(14, argusQueryHash(query));
  const sub15 = new PbWriter();
  sub15.putVarint(1, 1);
  sub15.putVarint(2, 1);
  sub15.putVarint(3, 1);
  sub15.putVarint(7, 0xc792eccc);
  bean.putProtobuf(15, sub15);
  bean.putUtf8(16, String(installId || ""));
  bean.putUtf8(20, "none");
  bean.putVarint(21, 738);
  const sub23 = new PbWriter();
  sub23.putUtf8(1, "NX551J");
  sub23.putVarint(2, 8196);
  sub23.putVarint(4, 0x80e0d800);
  bean.putProtobuf(23, sub23);
  bean.putVarint(25, 2);

  const protobuf = bean.toBuf();
  pkcs7Align(protobuf);
  const encPb = simonEncryptPadded(protobuf);
  const un = ARGUS_MAGIC8.concat(encPb, ARGUS_TAIL9);
  const buf = un.slice();
  for (let i = 8; i < un.length; i++) {
    buf[i] = (un[i] ^ ARGUS_MAGIC8[i % 8]) & 255;
  }
  buf.reverse();
  buf.push(0x61, 0x6f);
  pkcs7Align(buf);
  const encrypted = await aesCbcEncryptNoPad(buf, ARGUS_AES_KEY, ARGUS_AES_IV);
  return b64enc([0xf2, 0x81].concat(encrypted));
}

export function ladonEncrypt(
  khronos: number,
  licenseId: number,
  aid: number,
  random4: readonly number[],
): string {
  const dataStr = `${khronos}-${licenseId}-${aid}`;
  const md5HexStr = hex(md5Bytes(random4.concat(bytesOf(String(aid)))));
  const ht = zeros(288);
  const src = bytesOf(md5HexStr);
  for (let i = 0; i < Math.min(32, src.length); i++) ht[i] = src[i];
  let b0 = u64fromBytes(ht, 0);
  let b8 = u64fromBytes(ht, 8);
  const temp = [u64fromBytes(ht, 16), u64fromBytes(ht, 24)];
  for (let i = 0; i < 34; i++) {
    let x8 = u64add(u64ror(b8, 8), b0);
    x8 = u64xor(x8, u64(i));
    temp.push(x8);
    x8 = u64xor(x8, u64rol(b0, 3));
    const xb = u64toBytes(x8);
    for (let j = 0; j < 8; j++) ht[(i + 1) * 8 + j] = xb[j];
    b0 = x8;
    b8 = temp.shift() as bigint;
  }
  const htWords: bigint[] = [];
  for (let i = 0; i < 36; i++) htWords.push(u64fromBytes(ht, i * 8));
  const ds = bytesOf(dataStr);
  const size = ds.length;
  let newSize = size + (16 - (size % 16));
  if (size % 16 === 0) newSize = size + 16;
  const input = zeros(newSize);
  for (let i = 0; i < size; i++) input[i] = ds[i];
  const pad = newSize - size;
  for (let i = size; i < newSize; i++) input[i] = pad;
  let out: number[] = [];
  for (let blk = 0; blk < newSize / 16; blk++) {
    let data0 = u64fromBytes(input, blk * 16);
    let data1 = u64fromBytes(input, blk * 16 + 8);
    for (let i = 0; i < 34; i++) {
      data1 = u64xor(htWords[i], u64add(data0, u64ror(data1, 8)));
      data0 = u64xor(data1, u64rol(data0, 3));
    }
    out = out.concat(u64toBytes(data0), u64toBytes(data1));
  }
  return b64enc(random4.concat(out));
}

export async function playerRealHeaders(
  query: string,
  bodyBytes: readonly number[],
  ts: number,
  requestTicket: number,
  random: () => number = Math.random,
): Promise<Record<string, string>> {
  const aid =
    Number.parseInt(queryParamGet(query, "aid") || "1967", 10) || 1967;
  const deviceId = queryParamGet(query, "device_id") || "";
  const installId = queryParamGet(query, "iid") || "";
  const stubHex = bodyBytes.length ? hex(md5Bytes(bodyBytes)) : "";
  const ladonRand = [
    randomInt(0, 255, random),
    randomInt(0, 255, random),
    randomInt(0, 255, random),
    randomInt(0, 255, random),
  ];
  const headers: Record<string, string> = {
    "x-ss-req-ticket": String(requestTicket),
    "x-khronos": String(ts),
    "x-ladon": ladonEncrypt(ts, ARGUS_LICENSE, aid, ladonRand),
    "x-argus": await argusSign(
      query,
      stubHex,
      ts,
      aid,
      ARGUS_LICENSE,
      deviceId,
      installId,
      randomInt(0, 0xffffffff, random),
    ),
  };
  if (stubHex) headers["x-ss-stub"] = stubHex.toUpperCase();
  return headers;
}
