import {
  CONFIG_IV,
  CONFIG_KEY,
  INIT_VALUES,
  MAGIC_HEX,
  ORDERS2,
  R_CON2,
  R_ORDERS,
  S_BOX,
  SIGN_KEY,
  SV2,
  T001,
  TT01,
  TT02,
  UNKNOWN24,
} from "./data.ts";
import {
  be32,
  le32,
  rdBE,
  rdLE,
  rol32,
  ror32,
  xorBytes,
  zeros,
} from "./primitives.ts";
import {
  V5_COMPACT,
  V5_CON,
  V5_INIT,
  V5_ORDER,
  V5_SBOX,
  V5_WIRE,
} from "./v5-data.ts";

export { CONFIG_IV, CONFIG_KEY, MAGIC_HEX, SIGN_KEY, UNKNOWN24 };

function xtime(a: number): number {
  return a & 0x80 ? ((a << 1) ^ 0x1b) & 0xff : a << 1;
}

function toMatrix(bytes: readonly number[]): number[][] {
  const matrix: number[][] = [];
  for (let i = 0; i < bytes.length; i += 4) {
    matrix.push([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
  }
  return matrix;
}

function fromMatrix(matrix: readonly (readonly number[])[]): number[] {
  const out: number[] = [];
  for (const row of matrix) out.push(...row);
  return out;
}

function mixColumnsAes(state: number[][]): void {
  for (let i = 0; i < 4; i++) {
    const t = state[0][i] ^ state[1][i] ^ state[2][i] ^ state[3][i];
    const first = state[0][i];
    state[0][i] ^= t ^ xtime(state[0][i] ^ state[1][i]);
    state[1][i] ^= t ^ xtime(state[1][i] ^ state[2][i]);
    state[2][i] ^= t ^ xtime(state[2][i] ^ state[3][i]);
    state[3][i] ^= t ^ xtime(state[3][i] ^ first);
  }
}

/** 上游使用的 AES 变体；不能替换成标准 AES。 */
export class AesV3 {
  private readonly sbox: number[];
  private readonly con2: number[];
  private readonly order: number[];
  private readonly km: number[][];

  constructor(aesKey: readonly number[], khronos: number) {
    const ws = khronos & 3;
    this.sbox = S_BOX.slice(ws << 8, (ws << 8) + 256);
    this.con2 = R_CON2[ws];
    this.order = R_ORDERS[ws];
    this.km = toMatrix(this.expandKey(aesKey, INIT_VALUES[ws]));
  }

  private expandKey(aesKey: readonly number[], init: number): number[] {
    let mk: number[] = [];
    for (let i = 0; i < 4; i++) mk = mk.concat(le32(init));
    mk = xorBytes(mk, aesKey).concat(zeros(32));
    let rounds = 8;
    for (let i = 4; i < 12; i++) {
      const idx = 4 * (i - 1);
      let k0 = mk[idx];
      let k1 = mk[idx + 1];
      let k2 = mk[idx + 2];
      let k3 = mk[idx + 3];
      if ((i & 3) === 0) {
        const k00 = (init >>> (rounds & 24)) ^ this.sbox[k1];
        k1 = this.sbox[k2];
        k2 = this.sbox[k3];
        k3 = this.sbox[k0];
        k0 = k00 & 0xff;
      }
      rounds += 2;
      mk[idx + 4] = k0 ^ mk[idx - 12];
      mk[idx + 5] = k1 ^ mk[idx - 11];
      mk[idx + 6] = k2 ^ mk[idx - 10];
      mk[idx + 7] = k3 ^ mk[idx - 9];
    }
    return mk;
  }

  encrypt(data: readonly number[], iv: readonly number[]): number[] {
    const pt = AesV3.sumData(data);
    let prev = iv.slice();
    let key: number[] = [];
    for (let offset = 0; offset < 32; offset += 16) {
      const block = xorBytes(pt.slice(offset, offset + 16), prev);
      const encrypted = this.encryptBlock(block);
      key = key.concat(encrypted);
      prev = encrypted;
    }
    return [key[31]].concat(AesV3.mixColumnsData(data, key));
  }

  private encryptBlock(pt: readonly number[]): number[] {
    const state = toMatrix(pt);
    const km = this.km;
    const con2 = this.con2;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) state[i][j] ^= km[i][con2[j]];
    }
    for (let round = 1; round < 3; round++) {
      this.subBytes(state);
      this.shiftRows(state);
      if (round === 1) {
        for (let i = 0; i < 4; i++) {
          const row = state[i];
          state[i] = [row[con2[0]], row[con2[1]], row[con2[2]], row[con2[3]]];
        }
        mixColumnsAes(state);
      }
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          state[i][j] ^= km[round * 4 + i][con2[j]];
        }
      }
    }
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) state[i][j] ^= km[4 + i][j];
    }
    return fromMatrix(state);
  }

  private subBytes(state: number[][]): void {
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) state[i][j] = this.sbox[state[i][j]];
    }
    const rows = this.con2;
    const reordered = [
      state[rows[0]],
      state[rows[1]],
      state[rows[2]],
      state[rows[3]],
    ];
    for (let i = 0; i < 4; i++) state[i] = reordered[i];
  }

  private shiftRows(state: number[][]): void {
    const flat = fromMatrix(state);
    const order = this.order;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) state[i][j] = flat[order[i * 4 + j]];
    }
  }

  private static sumData(data: readonly number[]): number[] {
    const key = zeros(32);
    for (let i = 0; i < 31; i++) {
      const index = i * 8;
      let n = (data[index] >> 4) & 2;
      n |= data[index + 1] & 64;
      n |= (data[index + 2] >> 2) & 1;
      n |= (data[index + 3] << 3) & -128;
      n |= (data[index + 4] >> 1) & 4;
      n |= (data[index + 5] << 3) & 16;
      n |= (data[index + 6] << 5) & 32;
      n |= (data[index + 7] >> 4) & 8;
      key[i] = n & 0xff;
    }
    key[31] = 1;
    return key;
  }

  private static mixColumnsData(
    data: readonly number[],
    key: readonly number[],
  ): number[] {
    const out = data.slice();
    for (let i = 0; i < 31; i++) {
      const k = key[i];
      const index = i * 8;
      out[index] = (out[index] & -33) | ((k << 4) & 0xff & 32);
      out[index + 1] = (out[index + 1] & -65) | (k & 64);
      out[index + 2] = (out[index + 2] & -5) | ((k * 4) & 4);
      out[index + 3] = (out[index + 3] & -17) | ((k >> 3) & 16);
      out[index + 4] = (out[index + 4] & -9) | ((k + k) & 8);
      out[index + 5] = (out[index + 5] & -3) | ((k >> 3) & 2);
      out[index + 6] = (out[index + 6] & -2) | ((k >> 5) & 1);
      out[index + 7] = (out[index + 7] & 127) | ((k << 4) & 0xff & -128);
    }
    return out;
  }
}

function sumMd5(data: readonly number[]): number {
  let cs = 0x20220420;
  for (let i = 0; i < 12; i++) {
    let temp: number;
    if ((i & 1) === 0) {
      temp = (cs >>> 3) ^ cs;
      cs = data[i] ^ (cs << 7);
    } else {
      temp = (cs >>> 5) ^ cs;
      cs = data[i] | (cs << 11);
      cs ^= 0xffffffff;
    }
    cs = (cs ^ temp) >>> 0;
  }
  cs |= 4;
  cs ^= 0x1000000;
  return cs >>> 0;
}

function getIv(iv: number, data: readonly number[]): number {
  let out = iv;
  for (let i = 0; i < data.length; i++) {
    if ((i & 1) === 0) {
      out = ((out >>> 4) ^ out ^ (out << 6) ^ data[i]) >>> 0;
    } else {
      out = ~((out >>> 7) ^ out ^ (data[i] | (out << 12))) >>> 0;
    }
  }
  return out;
}

export function f13Iv(
  querySm3: readonly number[],
  bodyMd5: readonly number[],
  tsBytes: readonly number[],
): number {
  return getIv(getIv(getIv(0x20230928, querySm3), bodyMd5), tsBytes);
}

export function f13Branch(iv: number): number {
  const v0 = ((iv & 15) * 171) >> 9;
  return (iv & 15) - ((v0 * 3) & 0xff);
}

function padBytes(seed: readonly number[], shift: number): number[] {
  const pad: number[] = [];
  for (const value of seed) {
    pad.push(((value | (value << 8)) >> shift) & 0xff);
  }
  return pad;
}

export function hashF13(
  querySm3: readonly number[],
  bodyMd5: readonly number[],
  tsBytes: readonly number[],
  khronos: number,
): number[] {
  const iv = f13Iv(querySm3, bodyMd5, tsBytes);
  const branch = f13Branch(iv);
  if (branch === 0) {
    return branch0(((iv & 15) * 171) >> 9, khronos, querySm3, bodyMd5, tsBytes);
  }
  if (branch === 2) return branch2(iv, khronos, querySm3, bodyMd5, tsBytes);

  const sumIn = querySm3.concat(bodyMd5);
  let check = 0x20220420;
  for (let i = 0; i < 12 && i < sumIn.length; i++) {
    const temp = (i & 1) === 0 ? (check >>> 3) ^ check : (check >>> 5) ^ check;
    check = (i & 1) === 0 ? sumIn[i] ^ (check << 7) : sumIn[i] | (check << 11);
    if ((i & 1) !== 0) check = ~check;
    check = (check ^ temp) >>> 0;
  }
  check = ((check | 4) ^ 0x1000000) >>> 0;
  return querySm3.slice(0, 16).concat(bodyMd5, le32(check));
}

function branch0(
  ivV0: number,
  khronos: number,
  querySm3: readonly number[],
  bodyMd5: readonly number[],
  tsBytes: readonly number[],
): number[] {
  const ivV1 = TT01[ivV0];
  const countV1 = (ivV1 + khronos + 1) & 0xff;
  let countV2 = (ivV1 + khronos) >>> 0;
  const tt03: number[] = [];
  for (let i = 0; i < 64; i++) tt03[i] = ror32(TT02[i], countV1);
  const pad = padBytes([0xfa, 0x45, 0x61, 0xd7], (countV2 + 2) & 7);
  countV2 &= 0xff;
  const init = [
    ror32(0x7aba4fc8, countV2),
    ror32(0x67166507, countV2),
    ror32(0x6403fa00, countV2),
    ror32(0x340f512f, countV2),
    ror32(984304912, countV2),
    ror32(3005047866, countV2),
    ror32(2874125293, countV2),
    ror32(2152413264, countV2),
  ];
  const data = querySm3.concat(
    bodyMd5,
    tsBytes,
    pad,
    [0, 0, 0, 0, 0, 0, 1, 0xa0],
  );
  const di: number[] = [];
  for (let i = 0; i < data.length / 4; i++) di[i] = rdBE(data, i * 4);
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1];
    const di14 = di[i + 14];
    const r1 = rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3);
    const r2 = rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10);
    di.push((di0 + di[i + 9] + r1 + r2) >>> 0);
    di0 = di1;
  }
  const args = [
    [101, 5, 7, 6, 3, 2, 1, 0, 5, 4, 3],
    [96, 0, 6, 7, 5, 3, 2, 1, 5, 4, 4],
    [96, 7, 6, 2, 1, 4, 0, 5, 4, 3, 5],
    [99, 3, 6, 2, 4, 5, 1, 0, 0, 7, 6],
    [96, 0, 5, 6, 7, 3, 1, 2, 5, 4, 4],
    [100, 2, 0, 3, 5, 4, 6, 7, 2, 1, 5],
  ][ivV0];
  const vj = branch0Xor(init, ivV1, di, tt03, args);
  let ret: number[] = [];
  for (let i = 0; i < 8; i++) ret = ret.concat(be32((vj[i] + init[i]) >>> 0));
  ret = xorBytes(ret.slice(0, 16), ret.slice(16));
  return ret.concat(le32(sumMd5(ret)));
}

function branch0Xor(
  init: readonly number[],
  base: number,
  di: readonly number[],
  tt03: readonly number[],
  args: readonly number[],
): number[] {
  let d = init.slice();
  const [round, x1, x2, x3, x4, x5, x6, x7, x8, x9, x10] = args;
  for (let i = 0; i < round; i++) {
    const offset = base + i;
    const n0 = di[offset & 127];
    const n1 = ((d[x3] ^ d[x4]) & d[x1]) ^ d[x3];
    const n2 = rol32(d[x1], 26) ^ rol32(d[x1], 21) ^ rol32(d[x1], 7);
    const n3 = tt03[offset & 63];
    const n4 = (n0 + n1 + n2 + n3 + d[x5]) >>> 0;
    const n5 = rol32(d[x2], 30) ^ rol32(d[x2], 19) ^ rol32(d[x2], 10);
    const n6 = (d[x2] & d[x6]) | ((d[x2] | d[x6]) & d[x7]);
    const n7 = n5 + n6;
    const previous = d[x9];
    d = [d[7], d[0], d[1], d[2], d[3], d[4], d[5], d[6]];
    d[x10] = (n7 + n4) >>> 0;
    d[x8] = (previous + n4) >>> 0;
  }
  return d;
}

function branch2(
  iv: number,
  khronos: number,
  querySm3: readonly number[],
  bodyMd5: readonly number[],
  tsBytes: readonly number[],
): number[] {
  const n0 = (iv & 13) * 86;
  const ivV0 = ((n0 >>> 15) & 0xff) + ((n0 >>> 8) & 0xff);
  const n1 = T001[ivV0];
  const countV1 = (n1 + khronos + 1) & 0xff;
  const countV2 = (n1 + khronos) >>> 0;
  const pad = padBytes(
    [0x84, 0x96, 0x77, 0x9d, 0xd4, 0x15, 0x0b, 0xf8],
    (countV2 + 5) & 7,
  );
  const data = querySm3.concat(bodyMd5, tsBytes, pad, [0xa0, 1, 0, 0]);
  const index = ivV0 << 6;
  return md5sumV3(data, countV2, ORDERS2.slice(index, index + 64), countV1);
}

function md5sumV3(
  msg: readonly number[],
  countV2: number,
  orders: readonly number[],
  countV1: number,
): number[] {
  let count = countV2 & 0xff;
  const sv: number[] = [];
  for (let i = 0; i < 64; i++) sv[i] = ror32(SV2[i], countV1);
  const start = [
    ror32(0x79e0f2fb, count),
    ror32(0xc8b52570, count),
    ror32(0xebc2f8cd, count),
    ror32(0x7c104d93, count),
  ];
  count = (countV2 + 6) & 0xff;
  const end = [
    ror32(0x19be4866, count),
    ror32(0xe85986b4, count),
    ror32(0xe19b326e, count),
    ror32(0x71d1d7d4, count),
  ];
  const m: number[] = [];
  for (let i = 0; i < 16; i++) m[i] = rdLE(msg, i * 4);
  const shifts = [
    [7, 12, 17, 22],
    [5, 9, 14, 20],
    [4, 11, 16, 23],
    [6, 10, 15, 21],
  ];
  let a = start[0];
  let b = start[1];
  let c = start[2];
  let d = start[3];
  for (let i = 0; i < 64; i++) {
    const round = i >> 4;
    let f = 0;
    if (round === 0) f = (b & c) | (~b & d);
    else if (round === 1) f = (b & d) | (c & ~d);
    else if (round === 2) f = b ^ c ^ d;
    else f = c ^ (b | ~d);
    const t = (a + f + m[orders[i]] + sv[i]) >>> 0;
    const nextB = (b + rol32(t, shifts[round][i & 3])) >>> 0;
    a = d;
    d = c;
    c = b;
    b = nextB;
  }
  const out = le32(((start[0] + a) >>> 0) ^ end[0]).concat(
    le32(((start[1] + b) >>> 0) ^ end[1]),
    le32(((start[2] + c) >>> 0) ^ end[2]),
    le32(((start[3] + d) >>> 0) ^ end[3]),
  );
  return out.concat(le32(sumMd5(out)));
}

/** v5 取流使用的 AesV3 变体，S-box 与 bit 排列按 khronos 低两位切换。 */
export class AesV3V5 {
  private readonly box: number[];
  private readonly con: number[];
  private readonly order: number[];
  private readonly km: number[][];

  constructor(aesKey: readonly number[], khronos: number) {
    const ws = khronos & 3;
    this.box = V5_SBOX.slice(ws << 8, (ws << 8) + 256);
    this.con = V5_CON[ws];
    this.order = V5_ORDER[ws];
    this.km = toMatrix(this.expand(aesKey, V5_INIT[ws]));
  }

  private expand(aesKey: readonly number[], init: number): number[] {
    let mk: number[] = [];
    for (let i = 0; i < 4; i++) mk = mk.concat(le32(init));
    mk = xorBytes(mk, aesKey).concat(zeros(32));
    let rounds = 8;
    for (let i = 4; i < 12; i++) {
      const idx = 4 * (i - 1);
      let a = mk[idx];
      let b = mk[idx + 1];
      let c = mk[idx + 2];
      let d = mk[idx + 3];
      if ((i & 3) === 0) {
        const t = ((init >>> (rounds & 24)) ^ this.box[b]) & 0xff;
        b = this.box[c];
        c = this.box[d];
        d = this.box[a];
        a = t;
      }
      rounds += 2;
      mk[idx + 4] = a ^ mk[idx - 12];
      mk[idx + 5] = b ^ mk[idx - 11];
      mk[idx + 6] = c ^ mk[idx - 10];
      mk[idx + 7] = d ^ mk[idx - 9];
    }
    return mk;
  }

  private block(pt: readonly number[]): number[] {
    const s = toMatrix(pt);
    const km = this.km;
    const con = this.con;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) s[i][j] ^= km[i][con[j]];
    }
    for (let round = 1; round <= 2; round++) {
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) s[i][j] = this.box[s[i][j]];
      }
      const before = [s[0].slice(), s[1].slice(), s[2].slice(), s[3].slice()];
      for (let i = 0; i < 4; i++) s[i] = before[con[i]].slice();
      const flat = s[0].concat(s[1], s[2], s[3]);
      for (let i = 0; i < 16; i++) s[i >> 2][i & 3] = flat[this.order[i]];
      if (round === 1) {
        for (let i = 0; i < 4; i++) {
          const old = s[i].slice();
          s[i] = [old[con[0]], old[con[1]], old[con[2]], old[con[3]]];
        }
        mixColumnsAes(s);
      }
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          s[i][j] ^= km[round * 4 + i][con[j]];
        }
      }
    }
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) s[i][j] ^= km[4 + i][j];
    }
    return fromMatrix(s);
  }

  encrypt(source: readonly number[], iv: readonly number[]): number[] {
    const pt = zeros(32);
    for (let i = 0; i < 31; i++) {
      for (let j = 0; j < 8; j++) {
        pt[i] |= ((source[i * 8 + j] >>> V5_WIRE[j]) & 1) << V5_COMPACT[j];
      }
      pt[i] &= 0xff;
    }
    pt[31] = 1;
    const first = this.block(xorBytes(pt.slice(0, 16), iv));
    const key = first.concat(this.block(xorBytes(pt.slice(16, 32), first)));
    const out = source.slice();
    for (let i = 0; i < 31; i++) {
      for (let j = 0; j < 8; j++) {
        const at = i * 8 + j;
        out[at] =
          ((out[at] & ~(1 << V5_WIRE[j])) |
            (((key[i] >>> V5_COMPACT[j]) & 1) << V5_WIRE[j])) &
          0xff;
      }
    }
    return [key[31]].concat(out);
  }
}

export function f13BranchV5(iv: number): number {
  return (iv & 15) === 12 ? 0 : 1;
}

export function hashF13V5(
  querySm3: readonly number[],
  bodyMd5: readonly number[],
  tsBytes: readonly number[],
  khronos: number,
): number[] {
  const ivV1 = 0x9d4a97c2;
  const countV1 = (ivV1 + khronos + 1) & 0xff;
  const countV2 = (ivV1 + khronos) >>> 0;
  const tt: number[] = [];
  for (let i = 0; i < 64; i++) tt[i] = ror32(TT02[i], countV1);
  const pad = padBytes([0xfa, 0x45, 0x61, 0xd7], (countV2 + 2) & 7);
  const cnt = countV2 & 0xff;
  const init = [
    ror32(0x7aba4fc8, cnt),
    ror32(0x67166507, cnt),
    ror32(0x6403fa00, cnt),
    ror32(0x340f512f, cnt),
    ror32(984304912, cnt),
    ror32(3005047866, cnt),
    ror32(2874125293, cnt),
    ror32(2152413264, cnt),
  ];
  const data = querySm3.concat(
    bodyMd5,
    tsBytes,
    pad,
    [0, 0, 0, 0, 0, 0, 1, 0xa0],
  );
  const di: number[] = [];
  for (let i = 0; i < data.length / 4; i++) di[i] = rdBE(data, i * 4);
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1];
    const di14 = di[i + 14];
    di.push(
      (di0 +
        di[i + 9] +
        (rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3)) +
        (rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10))) >>>
        0,
    );
    di0 = di1;
  }
  const vj = branch0Xor(init, ivV1, di, tt, [96, 1, 3, 4, 0, 6, 5, 2, 0, 7, 7]);
  let ret: number[] = [];
  for (let i = 0; i < 8; i++) {
    ret = ret.concat(be32((vj[i] + init[i]) >>> 0));
  }
  const folded = xorBytes(ret.slice(0, 16), ret.slice(16));
  return folded.concat(le32((sumMd5(folded) | 0x20) >>> 0));
}
