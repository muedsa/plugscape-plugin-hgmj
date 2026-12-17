import { settings } from "@plugscape/sdk";

export type QualitySetting = "auto" | "1080" | "720" | "540" | "480" | "360";

export interface PluginConfig {
  quality: QualitySetting;
  debugPlayback: boolean;
}

const DEFAULT_CONFIG: PluginConfig = { quality: "auto", debugPlayback: false };
const QUALITY_VALUES = new Set<string>([
  "auto",
  "1080",
  "720",
  "540",
  "480",
  "360",
]);

let current: PluginConfig = { ...DEFAULT_CONFIG };

function normalizeQuality(value: string | null): QualitySetting {
  return value && QUALITY_VALUES.has(value)
    ? (value as QualitySetting)
    : "auto";
}

function normalizeSwitch(value: string | null): boolean {
  return value === "true" || value === "1";
}

export async function loadConfig(): Promise<PluginConfig> {
  await refreshConfig();
  return current;
}

/** 取流前重新读取设置，宿主里修改设置后无需重装插件。 */
export async function refreshConfig(): Promise<PluginConfig> {
  const [quality, debugPlayback] = await Promise.all([
    settings.get("quality"),
    settings.get("debugPlayback"),
  ]);
  current = {
    quality: normalizeQuality(quality),
    debugPlayback: normalizeSwitch(debugPlayback),
  };
  return current;
}

export function getConfig(): PluginConfig {
  return current;
}
