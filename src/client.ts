import { REQUEST_TIMEOUT_MS } from "./consts.ts";
import { deviceIds } from "./device.ts";
import { ensureHttpOk, fetchText, parseJsonText } from "./http.ts";
import {
  buildSignedHeaders,
  commonParams,
  urlEncode,
} from "./protocol/requests.ts";
import type { RequestRandom } from "./protocol/runtime.ts";
import { createRequestRandom } from "./protocol/runtime.ts";

/**
 * 通用 App 签名 POST：首页/目录、selector、详情和弹幕都走这一档。
 * 签名头部由协议层生成，HTTP 只通过 Plugscape 宿主原生接口发送。
 */
export async function signedPost(
  urlBase: string,
  extraParams: Record<string, string> = {},
  bodyStr = "",
  label = "hgmj 接口请求",
  extraHeaders: Record<string, string> = {},
): Promise<unknown> {
  const ids = await deviceIds();
  const random: RequestRandom = createRequestRandom();
  random.reportTime = Math.floor(random.nowMs / 1000);
  const params = commonParams(ids, random.nowMs);
  for (const [key, value] of Object.entries(extraParams)) {
    params[key] = value;
  }
  const query = urlEncode(params);
  const body = bodyStr || "";
  const headers = {
    ...buildSignedHeaders(query, body, ids, random, false),
    ...extraHeaders,
  };
  const url = urlBase + (urlBase.includes("?") ? "&" : "?") + query;
  const response = await fetchText(
    url,
    {
      method: "POST",
      headers,
      body,
      timeoutMs: REQUEST_TIMEOUT_MS,
    },
    label,
  );
  ensureHttpOk(response, label);
  return parseJsonText(response.text, label);
}
