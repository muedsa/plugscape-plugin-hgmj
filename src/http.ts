import { type HttpRequestInit, http, json, SourceError } from "@plugscape/sdk";
import { logWarn } from "./logger.ts";

export interface TextResponse {
  status: number;
  text: string;
  headers: Record<string, string>;
  headerValues: Record<string, string[]>;
  finalUrl: string;
}

export function isApiSuccessCode(code: unknown): boolean {
  return code === undefined || code === null || code === 0 || code === "0";
}

export async function fetchText(
  url: string,
  init: Omit<HttpRequestInit, "responseType">,
  label: string,
): Promise<TextResponse> {
  try {
    const response = await http.fetch(url, {
      ...init,
      responseType: "text",
    });
    return {
      status: response.status,
      text: response.text,
      headers: response.headers,
      headerValues: response.headerValues,
      finalUrl: response.finalUrl,
    };
  } catch (cause) {
    if (cause instanceof SourceError) {
      if (cause.code === "TIMEOUT") {
        throw new SourceError("TIMEOUT", `${label}超时`);
      }
      throw cause;
    }
    const message = cause instanceof Error ? cause.message : "";
    if (/timeout|timed out|超时/i.test(message)) {
      throw new SourceError("TIMEOUT", `${label}超时`);
    }
    throw new SourceError("NETWORK", `${label}失败`);
  }
}

export function ensureHttpOk(response: TextResponse, label: string): void {
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 429) {
    throw new SourceError("RATE_LIMITED", `${label}被限流`, {
      retryAfterMs: 30_000,
    });
  }
  throw new SourceError("NETWORK", `${label}失败（HTTP ${response.status}）`);
}

export async function parseJsonText(
  text: string,
  label: string,
): Promise<unknown> {
  try {
    return await json.parse(text, { largeInteger: "string" });
  } catch {
    throw new SourceError("PARSE", `${label}返回不是 JSON`);
  }
}

export function throwApiError(
  label: string,
  code: unknown,
  message?: unknown,
): never {
  const suffix =
    typeof message === "string" && message.trim()
      ? `：${message.trim().slice(0, 120)}`
      : "";
  if (String(code) === "429") {
    throw new SourceError("RATE_LIMITED", `${label}被限流${suffix}`, {
      retryAfterMs: 30_000,
    });
  }
  logWarn("hgmj 上游接口返回失败", { label, code: String(code) });
  throw new SourceError(
    "NETWORK",
    `${label}失败（code=${String(code)}）${suffix}`,
  );
}
