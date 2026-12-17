import { log } from "@plugscape/sdk";

/** 去掉查询串，避免关键词、设备号、视频 ID 等进入日志。 */
export function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    const queryIndex = value.indexOf("?");
    return queryIndex >= 0 ? value.slice(0, queryIndex) : value;
  }
}

export function errorText(error: unknown): string {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "unknown error";
  return text.replace(/https?:\/\/[^\s"'<>]+/g, (match) => safeUrl(match));
}

export function logInfo(
  message: string,
  details?: Record<string, unknown>,
): void {
  if (details) log.info(message, details);
  else log.info(message);
}

export function logWarn(
  message: string,
  details?: Record<string, unknown>,
): void {
  if (details) log.warn(message, details);
  else log.warn(message);
}

export function logError(
  message: string,
  details?: Record<string, unknown>,
): void {
  if (details) log.error(message, details);
  else log.error(message);
}
