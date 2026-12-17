import { compression, crypto, SourceError, storage } from "@plugscape/sdk";
import {
  KDF_SALT_HEX,
  KV_DEVICE,
  KV_IID,
  PLAYBACK_DEVICE_KEY,
  REGISTER_RETRY_MS,
  REGISTER_TIMEOUT_MS,
  REGISTER_URL,
  SEARCH_UA,
} from "./consts.ts";
import {
  ensureHttpOk,
  fetchText,
  isApiSuccessCode,
  parseJsonText,
} from "./http.ts";
import { logInfo, logWarn } from "./logger.ts";
import { isRecord, stringValue } from "./mappers.ts";
import { bytesOf, hex, md5Bytes, unhex } from "./protocol/primitives.ts";
import type { DeviceIds } from "./protocol/requests.ts";

export interface PlaybackDevice {
  deviceId: string;
  iid: string;
  cdid: string;
  cookie: string;
}

let genericIdsPromise: Promise<DeviceIds> | undefined;
let playbackDevice: PlaybackDevice | undefined;
let playbackPromise: Promise<PlaybackDevice> | undefined;
let registerRetryAfter = 0;

function toArray(bytes: Uint8Array): number[] {
  return Array.from(bytes);
}

function toUint8(bytes: readonly number[]): Uint8Array {
  return Uint8Array.from(bytes);
}

function randomDigits(length: number): string {
  let out = String(1 + Math.floor(Math.random() * 9));
  while (out.length < length) out += Math.floor(Math.random() * 10);
  return out;
}

function formatUuid(bytes: readonly number[]): string {
  const h = hex(bytes);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function isValidDeviceId(value: string): boolean {
  return /^\d{5,30}$/.test(value) && value !== "0";
}

function buildPlaybackCookie(
  cookies: Record<string, string>,
  fallbackIid: string,
): string {
  let value = "";
  const iid = cookies.install_id || fallbackIid || "";
  if (iid) value += `install_id=${iid}`;
  if (cookies.ttreq) value += `; ttreq=${cookies.ttreq}`;
  value += `; store-region=${cookies["store-region"] || "cn-he"}`;
  value += `; store-region-src=${cookies["store-region-src"] || "did"}`;
  return value;
}

function extractSetCookies(
  headerValues: Record<string, string[]>,
): Record<string, string> {
  const wanted = new Set([
    "install_id",
    "ttreq",
    "store-region",
    "store-region-src",
  ]);
  const result: Record<string, string> = {};
  for (const [header, values] of Object.entries(headerValues)) {
    if (header.toLowerCase() !== "set-cookie") continue;
    for (const raw of values) {
      const first = String(raw).split(";")[0].trim();
      const eq = first.indexOf("=");
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      if (!wanted.has(name)) continue;
      result[name] = first.slice(eq + 1).trim();
    }
  }
  return result;
}

function responseId(obj: Record<string, unknown>, name: string): string {
  const preferred = obj[`${name}_str`];
  const raw =
    preferred === undefined || preferred === null || preferred === ""
      ? obj[name]
      : preferred;
  if (typeof raw === "number") {
    return raw > 0 && Number.isInteger(raw) ? String(raw) : "";
  }
  const value = stringValue(raw);
  return /^\d{1,30}$/.test(value) && /[1-9]/.test(value) ? value : "";
}

async function createGenericDeviceIds(): Promise<DeviceIds> {
  const [storedDid, storedIid] = await Promise.all([
    storage.get<unknown>(KV_DEVICE),
    storage.get<unknown>(KV_IID),
  ]);
  let did = stringValue(storedDid);
  let iid = stringValue(storedIid);
  if (!/^\d{18}$/.test(did)) {
    did = randomDigits(18);
    await storage.set(KV_DEVICE, did);
  }
  if (!/^\d{18}$/.test(iid)) {
    iid = randomDigits(18);
    await storage.set(KV_IID, iid);
  }
  return { did, iid };
}

/** 通用签名请求使用的 18 位设备号，和匿名播放设备不是同一套身份。 */
export function deviceIds(): Promise<DeviceIds> {
  if (!genericIdsPromise) {
    genericIdsPromise = createGenericDeviceIds().catch((error: unknown) => {
      genericIdsPromise = undefined;
      throw error;
    });
  }
  return genericIdsPromise;
}

function readStoredPlaybackDevice(value: unknown): PlaybackDevice | undefined {
  if (!isRecord(value)) return undefined;
  const deviceId = stringValue(value.deviceId);
  const iid = stringValue(value.iid);
  const cdid = stringValue(value.cdid);
  if (!isValidDeviceId(deviceId) || !isValidDeviceId(iid)) return undefined;
  const cookie = stringValue(value.cookie) || buildPlaybackCookie({}, iid);
  return { deviceId, iid, cdid, cookie };
}

async function registerDeviceRaw(): Promise<PlaybackDevice> {
  const now = Date.now();
  if (registerRetryAfter && now < registerRetryAfter) {
    throw new SourceError("RATE_LIMITED", "匿名播放设备注册失败，10 秒后重试", {
      retryAfterMs: registerRetryAfter - now,
    });
  }

  try {
    const [
      uuidBytes,
      clientUuidBytes,
      requestUuidBytes,
      openUdidBytes,
      seedBytes,
    ] = await Promise.all([
      crypto.randomBytes(16),
      crypto.randomBytes(16),
      crypto.randomBytes(16),
      crypto.randomBytes(8),
      crypto.randomBytes(32),
    ]);
    const cdid = formatUuid(toArray(uuidBytes));
    const header = {
      display_name: "红果免费短剧",
      update_version_code: 73932,
      manifest_version_code: 73932,
      app_version_minor: "7.3.9.32",
      aid: 8662,
      channel: "update_64",
      package: "com.phoenix.read",
      app_version: "7.3.9.32",
      version_code: 73932,
      sdk_version: "3.7.0-rc.34-fanqie-xiaoshuo",
      sdk_target_version: 29,
      git_hash: "3a88f4e",
      os: "Android",
      os_version: "16",
      os_api: 36,
      device_model: "25053RT47C",
      device_brand: "Redmi",
      device_manufacturer: "Redmi",
      cpu_abi: "arm64-v8a",
      release_build: "b5e187f",
      density_dpi: 520,
      display_density: "mdpi",
      resolution: "1280x2772",
      language: "zh",
      timezone: 8,
      access: "wifi",
      not_request_sender: 0,
      carrier: "CHINA MOBILE",
      mcc_mnc: "46000",
      rom: "eng.root.20231116.160340",
      rom_version: "W528JS release-keys",
      cdid,
      sig_hash: "56a962410c494bbaf0b58dba20cae56f",
      openudid: hex(toArray(openUdidBytes)),
      clientudid: formatUuid(toArray(clientUuidBytes)),
      ipv6_list: [],
      region: "CN",
      tz_name: "Asia/Shanghai",
      tz_offset: 28800,
      sim_region: "cn",
      sim_serial_number: [],
      oaid_may_support: false,
      req_id: formatUuid(toArray(requestUuidBytes)),
      device_platform: "android",
      custom: {
        account_region_src: "fallback",
        account_region: "cn",
        host_bit: 64,
        dragon_device_type: "phone",
      },
      pre_installed_channel: "",
      apk_first_install_time: now,
      is_system_app: 0,
      sdk_flavor: "china",
      guest_mode: 0,
    };

    const jsonBytes = bytesOf(
      JSON.stringify({ magic_tag: "ss_app_log", header, _gen_time: now }),
    );
    const compressed = await compression.compress("gzip", toUint8(jsonBytes));
    const compressedBytes = toArray(compressed);
    const randomHex32 = hex(toArray(seedBytes));

    const firstDigest = toArray(await crypto.digest("SHA-512", seedBytes));
    const derivedBytes = toArray(
      await crypto.digest(
        "SHA-512",
        toUint8(unhex(hex(firstDigest) + KDF_SALT_HEX)),
      ),
    );
    const derivedHex = hex(derivedBytes);
    const key = unhex(derivedHex.slice(0, 32));
    const iv = unhex(derivedHex.slice(32, 64));
    const plainHash = hex(toArray(await crypto.digest("SHA-512", compressed)));
    const plainBytes = unhex(`${plainHash}${hex(compressedBytes)}`);
    const padding = 16 - (plainBytes.length % 16);
    for (let i = 0; i < padding; i++) plainBytes.push(padding);
    const cipher = await crypto.encrypt(
      { name: "AES-CBC", iv: toUint8(iv), padding: "none" },
      toUint8(key),
      toUint8(plainBytes),
    );
    const dataBytes = unhex(
      `746305100000${randomHex32}${hex(toArray(cipher))}`,
    );

    const headers: Record<string, string> = {
      "User-Agent": SEARCH_UA,
      Accept: "application/json",
      "Content-Type": "application/octet-stream;tt-data=a",
      "log-encode-type": "gzip",
      "x-ss-dp": "8662",
      "x-ss-req-ticket": String(now),
      "x-vc-bdturing-sdk-version": "4.0.3.cn",
      lc: "101",
      "sdk-version": "2",
      "passport-sdk-version": "5051452",
      "x-neptune": "-8|50:51:59:30:40:47:49:39",
      "x-ss-stub": hex(md5Bytes(dataBytes)).toUpperCase(),
    };

    const response = await fetchText(
      REGISTER_URL,
      {
        method: "POST",
        headers,
        body: toUint8(dataBytes),
        timeoutMs: REGISTER_TIMEOUT_MS,
      },
      "匿名播放设备注册",
    );
    ensureHttpOk(response, "匿名播放设备注册");
    const parsed = await parseJsonText(response.text, "匿名播放设备注册");
    if (!isRecord(parsed)) {
      throw new SourceError("PARSE", "匿名播放设备注册返回格式无效");
    }
    const deviceId = responseId(parsed, "device_id");
    const iid = responseId(parsed, "install_id");
    const code = parsed.code !== undefined ? parsed.code : parsed.Code;
    if (!deviceId || !iid) {
      throw new SourceError("PARSE", "匿名播放设备注册返回了无效的设备标识");
    }
    if (!isApiSuccessCode(code)) {
      throw new SourceError(
        "NETWORK",
        `匿名播放设备注册失败（code=${String(code)}）`,
      );
    }

    const playCookie = buildPlaybackCookie(
      extractSetCookies(response.headerValues),
      iid,
    );
    const device: PlaybackDevice = { deviceId, iid, cdid, cookie: playCookie };
    playbackDevice = device;
    registerRetryAfter = 0;
    try {
      await storage.set(PLAYBACK_DEVICE_KEY, device);
    } catch (error) {
      logWarn("hgmj 播放设备记录写入失败", {
        stage: "device",
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    logInfo("hgmj 匿名播放设备已注册");
    return device;
  } catch (error) {
    registerRetryAfter = Date.now() + REGISTER_RETRY_MS;
    if (error instanceof SourceError) throw error;
    throw new SourceError("NETWORK", "匿名播放设备注册失败");
  }
}

async function loadOrRegisterPlaybackDevice(): Promise<PlaybackDevice> {
  const stored = readStoredPlaybackDevice(
    await storage.get<unknown>(PLAYBACK_DEVICE_KEY),
  );
  if (stored) {
    playbackDevice = stored;
    return stored;
  }
  return registerDeviceRaw();
}

/** 搜索使用的匿名播放设备；并发调用共享同一个请求。 */
export function registerPlaybackDevice(): Promise<PlaybackDevice> {
  if (playbackDevice) return Promise.resolve(playbackDevice);
  if (!playbackPromise) {
    let pending: Promise<PlaybackDevice>;
    pending = loadOrRegisterPlaybackDevice()
      .then((device) => {
        playbackDevice = device;
        return device;
      })
      .finally(() => {
        if (playbackPromise === pending) playbackPromise = undefined;
      });
    playbackPromise = pending;
  }
  return playbackPromise;
}

/** 取流时源脚本会重新注册一台设备；不复用搜索的持久身份。 */
export function freshPlaybackIdentity(): Promise<PlaybackDevice> {
  playbackDevice = undefined;
  return registerDeviceRaw();
}

export async function clearPlaybackDevice(): Promise<void> {
  playbackDevice = undefined;
  registerRetryAfter = 0;
  try {
    await storage.delete(PLAYBACK_DEVICE_KEY);
  } catch (error) {
    logWarn("hgmj 清理播放设备记录失败", {
      stage: "device",
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

/** 新会话重新读取持久记录，丢弃上一个会话的内存态。 */
export function resetDeviceSession(): void {
  genericIdsPromise = undefined;
  playbackDevice = undefined;
  playbackPromise = undefined;
  registerRetryAfter = 0;
}
