/** LLMは自分のPCのexoだけ。ループバック以外のアドレスは拒否する。 */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const DEFAULT_LLM_URL = "http://127.0.0.1:52415";

export function resolveLlmUrl(raw: string | undefined): URL {
  const url = new URL(raw && raw.trim() ? raw : DEFAULT_LLM_URL);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("LLM_URL は http(s) のみ");
  }
  if (!LOOPBACK.has(url.hostname)) {
    throw new Error("LLM_URL は自分のPC（localhost）だけ指定できます");
  }
  return url;
}

/** harass-buster のPCサーバー(センサー・解析)も、同じPCのものだけに接続する */
export const DEFAULT_HARASS_URL = "http://127.0.0.1:8000";

export function resolveHarassUrl(raw: string | undefined): URL {
  const url = new URL(raw && raw.trim() ? raw : DEFAULT_HARASS_URL);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("HARASS_BUSTER_URL は http(s) のみ");
  if (!LOOPBACK.has(url.hostname)) throw new Error("HARASS_BUSTER_URL は自分のPC（localhost）だけ指定できます");
  return url;
}
