import { assertUrlUsable } from "../feedback/feedback.config.ts";
import { isLocalBase } from "./local/local.here.ts";
import type { SpeechFail } from "./speech.types.ts";

// One OpenAI-style request to a speech provider: the key only in the Authorization header, never in an error; redirects
// are not followed; the HTTP status picks the failure class (speech.health.ts).

export const SPEECH_TIMEOUT_MS = 60_000;
/** A listening request for a short clip (a spoken turn) gives up after this, so a slow provider costs seconds, not a minute (T-877). */
export const LISTEN_TIMEOUT_MIN_MS = 15_000;
/** Extra wait per second of audio: a long voice note or upload still gets up to SPEECH_TIMEOUT_MS. */
export const LISTEN_MS_PER_AUDIO_S = 500;
/** How long one listening request may take for a clip of `seconds` (unknown length: the full SPEECH_TIMEOUT_MS). */
export const listenTimeoutMs = (seconds?: number): number =>
  seconds === undefined || !Number.isFinite(seconds) ? SPEECH_TIMEOUT_MS : Math.min(SPEECH_TIMEOUT_MS, LISTEN_TIMEOUT_MIN_MS + Math.max(0, seconds) * LISTEN_MS_PER_AUDIO_S);
/** How long a call to this computer may take: its engine may have to start first. */
export const LOCAL_TIMEOUT_MS = 135_000;
/** The `fetch` of a speech call: this computer's address goes to its engine, loaded only then; any other goes out unchanged. */
export const speechFetch = async (url: string, init?: RequestInit): Promise<Response> =>
  isLocalBase(url) ? (await import("./local/local.run.ts")).speechFetch(url, init) : fetch(url, init);
/** A key with this value means "no key needed": no Authorization header is sent. */
export const NO_KEY = "none";
/** True when `key` goes in an Authorization header (not empty, not NO_KEY). */
export const sendsKey = (key: string | null | undefined): key is string => !!key && key !== NO_KEY;
/** The Authorization header of `key`, or none. */
export const authHeader = (key: string): Record<string, string> => (sendsKey(key) ? { authorization: `Bearer ${key}` } : {});
const MESSAGE_MAX = 200;

export class SpeechCallError extends Error {
  /** `status`: the HTTP status, null when nothing answered. */
  constructor(readonly cls: SpeechFail, message: string, readonly retryAfterS: number | null = null, readonly status: number | null = null) {
    super(message.slice(0, MESSAGE_MAX));
    this.name = "SpeechCallError";
  }
}

export interface SpeechHttpOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Clock for an HTTP-date retry-after. */
  now?: () => number;
}

/** Seconds of a retry-after header (seconds or an HTTP date); null when absent or unreadable. */
export function retryAfterSeconds(value: string | null, now: number): number | null {
  if (!value?.trim()) return null;
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, n);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, (at - now) / 1000) : null;
}

/** The failure class of an HTTP status; null for a success. */
export function classOf(status: number): SpeechFail | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "billing";
  if (status === 429) return "rate";
  if (status === 400 || status === 413 || status === 415 || status === 422) return "input";
  return "server";
}

/** Largest model list read (1 MB): a provider's list is small, a runaway body is not. */
export const LIST_MAX_BYTES = 1_000_000;

/** The JSON of a response read at most `max` bytes; null when it is bigger or not JSON. The body is always cancelled after. */
export async function readJsonCapped(res: Response, max = LIST_MAX_BYTES): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) return null;
      parts.push(value);
    }
  } catch {
    return null; // an unreadable list counts as no list: callers fall back
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  try {
    return JSON.parse(new TextDecoder().decode(Buffer.concat(parts)));
  } catch {
    return null;
  }
}

/** Sends the request and returns a 2xx response; anything else throws `SpeechCallError`. */
export async function speechCall(url: string, init: RequestInit, key: string, o: SpeechHttpOptions = {}): Promise<Response> {
  const scrub = (text: string) => (sendsKey(key) ? text.replaceAll(key, "***") : text);
  try {
    assertUrlUsable(url, "speech provider address");
  } catch (err) {
    throw new SpeechCallError("network", scrub((err as Error).message));
  }
  let res: Response;
  try {
    const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? SPEECH_TIMEOUT_MS), ...(o.signal ? [o.signal] : [])]);
    res = await (o.fetch ?? speechFetch)(url, { ...init, headers: { ...init.headers, ...authHeader(key) }, redirect: "manual", signal });
  } catch (err) {
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") throw new SpeechCallError("timeout", "did not answer in time");
    throw new SpeechCallError("network", scrub(`request failed: ${(err as Error).message}`));
  }
  const cls = classOf(res.status);
  if (!cls) return res;
  await res.body?.cancel().catch(() => undefined); // the error body is not read: it may echo the request
  const retry = cls === "rate" ? retryAfterSeconds(res.headers.get("retry-after"), (o.now ?? Date.now)()) : null;
  throw new SpeechCallError(cls, res.status >= 300 && res.status < 400 ? `redirected (${res.status})` : `answered ${res.status}`, retry, res.status);
}
