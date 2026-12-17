/**
 * 源脚本使用的同步字节与摘要函数。
 *
 * 签名构造会把 SM3、MD5 和大量位运算串在同一个同步表达式里；宿主原生
 * `crypto.digest` 虽然提供 MD5，但它是异步接口，在这里逐个改写会打断签名
 * 构造。因此这部分保持纯 JS，实现与参考脚本逐字节一致。
 */

export type ByteArray = number[];

export function bytesOf(value: unknown): ByteArray {
  const str = String(value == null ? "" : value);
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {
      const cp =
        0x10000 + ((c - 0xd800) << 10) + (str.charCodeAt(++i) - 0xdc00);
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 63),
        0x80 | ((cp >> 6) & 63),
        0x80 | (cp & 63),
      );
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return out;
}

export function asciiOf(bytes: readonly number[]): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

export function le32(n: number): ByteArray {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

export function be32(n: number): ByteArray {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

export function rdBE(bytes: readonly number[], index: number): number {
  return (
    ((bytes[index] << 24) |
      (bytes[index + 1] << 16) |
      (bytes[index + 2] << 8) |
      bytes[index + 3]) >>>
    0
  );
}

export function rdLE(bytes: readonly number[], index: number): number {
  return (
    (bytes[index] |
      (bytes[index + 1] << 8) |
      (bytes[index + 2] << 16) |
      (bytes[index + 3] << 24)) >>>
    0
  );
}

export function hex(bytes: ArrayLike<number>): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += (bytes[i] < 16 ? "0" : "") + (bytes[i] & 255).toString(16);
  }
  return s;
}

export function unhex(value: unknown): ByteArray {
  const s = String(value || "").replace(/[^0-9a-fA-F]/g, "");
  const out: number[] = [];
  for (let i = 0; i + 1 < s.length; i += 2) {
    out.push(Number.parseInt(s.slice(i, i + 2), 16));
  }
  return out;
}

export function xorBytes(
  left: readonly number[],
  right: readonly number[],
): ByteArray {
  const out: number[] = [];
  for (let i = 0; i < left.length; i++) out.push(left[i] ^ right[i]);
  return out;
}

export function zeros(length: number): ByteArray {
  return new Array<number>(length).fill(0);
}

export const B64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function b64enc(bytes: readonly number[]): string {
  let s = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const m =
      (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
    s +=
      B64[m >> 18] +
      B64[(m >> 12) & 63] +
      (i + 1 < bytes.length ? B64[(m >> 6) & 63] : "=") +
      "=";
  }
  return s;
}

export function b64dec(value: unknown): ByteArray {
  const str = String(value || "")
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/[^A-Za-z0-9+/]/g, "");
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < str.length; i++) {
    buf = ((buf << 6) | B64.indexOf(str.charAt(i))) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 255);
    }
  }
  return out;
}

export function rol32(x: number, n: number): number {
  n &= 31;
  return n ? ((x << n) | (x >>> (32 - n))) >>> 0 : x >>> 0;
}

export function ror32(x: number, n: number): number {
  n &= 31;
  return n ? ((x >>> n) | (x << (32 - n))) >>> 0 : x >>> 0;
}

export function rl8(x: number, k: number): number {
  const s = k & 7;
  return ((x << s) | (x >> (8 - s))) & 0xff;
}

export function popcount(n: number): number {
  let c = 0;
  while (n) {
    c += n & 1;
    n >>>= 1;
  }
  return c;
}

export function sm3(msg: readonly number[]): ByteArray {
  let data = msg.slice();
  const bitLen = msg.length * 8;
  data.push(0x80);
  while (data.length % 64 !== 56) data.push(0);
  data = data.concat(be32(Math.floor(bitLen / 4294967296)), be32(bitLen >>> 0));
  const v = [
    0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa,
    0xe38dee4d, 0xb0fb0e4e,
  ];
  for (let off = 0; off < data.length; off += 64) {
    const w: number[] = [];
    const w1: number[] = [];
    let i = 0;
    let j = 0;
    for (i = 0; i < 16; i++) w[i] = rdBE(data, off + i * 4);
    for (i = 16; i < 68; i++) {
      const x = (w[i - 16] ^ w[i - 9] ^ rol32(w[i - 3], 15)) >>> 0;
      w[i] =
        (x ^ rol32(x, 15) ^ rol32(x, 23) ^ rol32(w[i - 13], 7) ^ w[i - 6]) >>>
        0;
    }
    for (i = 0; i < 64; i++) w1[i] = (w[i] ^ w[i + 4]) >>> 0;
    let a = v[0];
    let b = v[1];
    let c = v[2];
    let d = v[3];
    let e = v[4];
    let f = v[5];
    let g = v[6];
    let h = v[7];
    for (j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const ss1 = rol32((rol32(a, 12) + e + rol32(tj, j % 32)) >>> 0, 7);
      const ss2 = (ss1 ^ rol32(a, 12)) >>> 0;
      const ff = j < 16 ? a ^ b ^ c : (a & b) | (a & c) | (b & c);
      const gg = j < 16 ? e ^ f ^ g : (e & f) | (~e & g);
      const tt1 = (ff + d + ss2 + w1[j]) >>> 0;
      const tt2 = (gg + h + ss1 + w[j]) >>> 0;
      d = c;
      c = rol32(b, 9);
      b = a;
      a = tt1;
      h = g;
      g = rol32(f, 19);
      f = e;
      e = (tt2 ^ rol32(tt2, 9) ^ rol32(tt2, 17)) >>> 0;
    }
    const nv = [a, b, c, d, e, f, g, h];
    for (i = 0; i < 8; i++) v[i] = (v[i] ^ nv[i]) >>> 0;
  }
  const out: number[] = [];
  for (let k = 0; k < 8; k++) out.push(...be32(v[k]));
  return out;
}

const MD5_S: readonly number[] = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
  9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
  16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21,
];

const MD5_K: readonly number[] = Array.from(
  { length: 64 },
  (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 4294967296) >>> 0,
);

export function md5Bytes(msg: readonly number[]): ByteArray {
  const data = msg.slice();
  const bitLen = msg.length * 8;
  data.push(0x80);
  while (data.length % 64 !== 56) data.push(0);
  data.push(...le32(bitLen >>> 0), ...le32(Math.floor(bitLen / 4294967296)));
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  for (let off = 0; off < data.length; off += 64) {
    const m: number[] = [];
    let i = 0;
    for (i = 0; i < 16; i++) m[i] = rdLE(data, off + i * 4);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + MD5_K[i] + m[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rol32(f, MD5_S[i])) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  return [...le32(a0), ...le32(b0), ...le32(c0), ...le32(d0)];
}
