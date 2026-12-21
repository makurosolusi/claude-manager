import { assertUrlUsable } from "../feedback/feedback.config.ts";
import type { SpeechFail } from "./speech.types.ts";

// One OpenAI-style request to a speech provider: the key only in the Authorization header, never in an error; redirects
// are not followed; the HTTP status picks the failure class (speech.health.ts).

export const SPEECH_TIMEOUT_MS = 60_000;
const MESSAGE_MAX = 200;

export class SpeechCallError extends Error {
  constructor(readonly cls: SpeechFail, message: string, readonly retryAfterS: number | null = null) {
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

/** Sends the request and returns a 2xx response; anything else throws `SpeechCallError`. */
export async function speechCall(url: string, init: RequestInit, key: string, o: SpeechHttpOptions = {}): Promise<Response> {
  const scrub = (text: string) => (key ? text.replaceAll(key, "***") : text);
  try {
    assertUrlUsable(url, "speech provider address");
  } catch (err) {
    throw new SpeechCallError("network", scrub((err as Error).message));
  }
  let res: Response;
  try {
    const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? SPEECH_TIMEOUT_MS), ...(o.signal ? [o.signal] : [])]);
    res = await (o.fetch ?? fetch)(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${key}` }, redirect: "manual", signal });
  } catch (err) {
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") throw new SpeechCallError("timeout", "did not answer in time");
    throw new SpeechCallError("network", scrub(`request failed: ${(err as Error).message}`));
  }
  const cls = classOf(res.status);
  if (!cls) return res;
  await res.body?.cancel().catch(() => undefined); // the error body is not read: it may echo the request
  const retry = cls === "rate" ? retryAfterSeconds(res.headers.get("retry-after"), (o.now ?? Date.now)()) : null;
  throw new SpeechCallError(cls, res.status >= 300 && res.status < 400 ? `redirected (${res.status})` : `answered ${res.status}`, retry);
}
