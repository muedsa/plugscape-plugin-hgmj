import { b64enc } from "./primitives.ts";

export interface ProtocolProcessInfo {
  processNonce: string;
  processStarted: number;
}

function createProcessNonce(): string {
  try {
    const bytes: number[] = [];
    for (let i = 0; i < 18; i++) bytes.push(Math.floor(Math.random() * 256));
    return b64enc(bytes)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  } catch {
    return String(Date.now());
  }
}

/** 每个会话的进程随机数；参考脚本在模块加载时生成一次。 */
export const protocolProcess: ProtocolProcessInfo = {
  processNonce: createProcessNonce(),
  processStarted: Date.now(),
};

export interface RequestRandom extends Partial<ProtocolProcessInfo> {
  nowMs: number;
  protoRand: number;
  launchTime: number;
  pid: number;
  hashRand: number;
  xmRand: number;
  heliosRand: number;
  xgRand: number;
  reportTime: number;
  versionName?: string;
}

export function randomInt(
  low: number,
  high: number,
  random: () => number = Math.random,
): number {
  return low + Math.floor(random() * (high - low + 1));
}

/** 字段生成顺序与参考脚本一致，便于用同一随机序列生成测试向量。 */
export function createRequestRandom(
  nowMs = Date.now(),
  random: () => number = Math.random,
): RequestRandom {
  return {
    nowMs,
    protoRand: randomInt(0, 0xffffffff, random),
    launchTime: randomInt(100, 120, random),
    pid: randomInt(10001, 12000, random),
    hashRand: randomInt(0, 0xffffffff, random),
    xmRand: randomInt(0, 0xffffffff, random),
    heliosRand: randomInt(1, 0xffffffff, random),
    xgRand: randomInt(0, 0xffff, random),
    reportTime: Math.floor(nowMs / 1000),
  };
}
