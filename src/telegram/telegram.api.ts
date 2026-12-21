import { scrub } from "../secrets/secrets.run.ts";
import { TELEGRAM_API_BASE, TgApiError, type TgApi } from "./telegram.types.ts";

/** Default per-call timeout; getUpdates passes its own (long-poll seconds plus a margin). */
export const TG_CALL_TIMEOUT_MS = 15_000;
/** Default timeout of a file download (a voice note of up to 20 MB). */
export const TG_FILE_TIMEOUT_MS = 60_000;
/** A getFile `file_path` this client downloads: plain path characters only, never `..` (checked apart). */
const FILE_PATH_RE = /^[\w./-]{1,200}$/;

/** Telegram's reply envelope. */
interface TgReply {
  ok: boolean;
  result?: unknown;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

/** 400 from HTML parse mode (bad entities): the caller resends the text as plain text. */
export const isParseError = (err: unknown): boolean =>
  err instanceof TgApiError && err.code === 400 && /can't parse entities|can't find end of the entity/i.test(err.description);

/** 401: the token is revoked or wrong; nothing will work until the owner replaces it. */
export const isDeadToken = (err: unknown): boolean => err instanceof TgApiError && err.code === 401;

/** 409: another getUpdates consumer or an active webhook. */
export const isConflict = (err: unknown): boolean => err instanceof TgApiError && err.code === 409;

/** Text that may be shown or logged, with the token (and its hex form) replaced by `***`. */
const clean = (text: string, token: string): string => (token ? scrub(text, token) : text);

/** A Bot API client for `token`; `baseUrl` is the test seam (H1), never read from config or env. */
export function createTgApi(token: string, baseUrl: string = TELEGRAM_API_BASE): TgApi {
  const root = `${baseUrl.replace(/\/+$/, "")}/bot${token}`;
  const fileRoot = `${baseUrl.replace(/\/+$/, "")}/file/bot${token}`;
  return {
    async call<T>(method: string, params: Record<string, unknown> | FormData, timeoutMs = TG_CALL_TIMEOUT_MS, signal?: AbortSignal): Promise<T> {
      const body = params instanceof FormData ? params : JSON.stringify(params);
      const headers = params instanceof FormData ? undefined : { "content-type": "application/json" };
      let res: Response;
      try {
        res = await fetch(`${root}/${method}`, { method: "POST", headers, body, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        const e = err as Error;
        if (signal?.aborted) throw new Error(`telegram ${method}: aborted`);
        const why = e.name === "TimeoutError" ? `timed out after ${timeoutMs} ms` : clean(e.message, token);
        // No `cause`: the original error can carry the request URL, which holds the token.
        throw new Error(`telegram ${method}: network error: ${why}`);
      }
      let reply: TgReply;
      try {
        reply = (await res.json()) as TgReply;
      } catch (err) {
        throw new TgApiError(method, res.status, `non-JSON reply (HTTP ${res.status}): ${clean((err as Error).message, token)}`);
      }
      if (reply.ok) return reply.result as T;
      const code = reply.error_code ?? res.status;
      throw new TgApiError(method, code, clean(reply.description ?? `HTTP ${res.status}`, token), reply.parameters?.retry_after);
    },
    async file(path: string, maxBytes: number, timeoutMs = TG_FILE_TIMEOUT_MS): Promise<Uint8Array> {
      if (!FILE_PATH_RE.test(path) || path.includes("..")) throw new Error("telegram file: refused an unexpected file path");
      try {
        // The URL holds the token: no redirect is followed, and no error keeps a `cause`.
        const res = await fetch(`${fileRoot}/${path}`, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await readCapped(res, maxBytes);
      } catch (err) {
        const e = err as Error;
        throw new Error(`telegram file: ${e.name === "TimeoutError" ? `timed out after ${timeoutMs} ms` : clean(e.message, token)}`);
      }
    },
  };
}

/** The body of `res`, refused (and the download stopped) once it passes `maxBytes`. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const tooBig = () => new Error(`larger than ${maxBytes} bytes`);
  if (Number(res.headers.get("content-length")) > maxBytes) {
    await res.body?.cancel();
    throw tooBig();
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > maxBytes) throw tooBig(); // leaving the loop cancels the stream
    parts.push(part);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) out.set(part, (at += part.length) - part.length);
  return out;
}
