import type { ConnEntry, ConnQuotaReading, ConnUsage } from "./connections.types.ts";

// A proxy's own count of a token's quota, `GET {base}/v1/usage`. The token goes only into the x-api-key header, to the
// entry's own host; no body, header or error text of the call is ever logged.

export const USAGE_TIMEOUT_MS = 5_000;
const USAGE_MAX_BYTES = 64_000;
/** A forecast needs this many readings over at least this long, and is not given further ahead than `FORECAST_AHEAD_MS`. */
const FORECAST_READINGS = 3;
const FORECAST_SPAN_MS = 30 * 60_000;
const FORECAST_AHEAD_MS = 24 * 3_600_000;

export type ParseUsage = (body: unknown, now: number) => ConnUsage | null;

/**
 * The only place that knows the proxy's field names. They are not known yet (docs/plans/quota-warning.md), so every
 * answer reads as unknown: nothing is shown or warned. So changes/ does not announce the warning yet; whoever writes the
 * parser adds its `.new.md` fragment (quota line in Connections, told at 80% and 95%).
 */
export const parseUsage: ParseUsage = () => null;

/** "unsupported": this address has no usage to tell. "retry": it did not answer now. */
export type UsageAnswer = { usage: ConnUsage } | "unsupported" | "retry";

const usable = (u: ConnUsage): boolean => Number.isFinite(u.used) && Number.isFinite(u.limit) && u.limit > 0 && u.used >= 0;

export async function fetchUsage(e: ConnEntry, o: { fetch?: typeof fetch; parse?: ParseUsage; now?: number } = {}): Promise<UsageAnswer> {
  if (!e.token || !e.baseUrl) return "unsupported";
  const root = e.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`${root}/v1/usage`, { headers: { "x-api-key": e.token }, redirect: "manual", signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
  } catch {
    return "retry"; // the error text may carry the request; it is not kept or logged
  }
  // A used-up key may be answered 429: that is no sign the address lacks a usage page.
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    return res.status >= 500 || res.status === 429 ? "retry" : "unsupported";
  }
  let text: string | null;
  try {
    text = await readCapped(res, USAGE_MAX_BYTES);
  } catch {
    return "retry"; // cut, timed out or aborted on the way; the error text is not kept or logged
  }
  if (text === null) return "unsupported";
  try {
    const usage = (o.parse ?? parseUsage)(JSON.parse(text), o.now ?? Date.now());
    return usage && usable(usage) ? { usage } : "unsupported";
  } catch {
    return "unsupported"; // not JSON, or a body the parser cannot take apart
  }
}

/** The whole body; null when it is bigger than `max` bytes. Throws when it does not arrive whole (`readJsonCapped` hides that). */
async function readCapped(res: Response, max: number): Promise<string | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the body.
  for await (const part of res.body ?? []) {
    size += part.byteLength;
    if (size > max) return null;
    parts.push(part);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

/** When the quota runs out at the speed of the readings (ms epoch); null when they are too few or it is far off. */
export function runsOutAt(readings: readonly ConnQuotaReading[], limit: number, now: number): number | null {
  const first = readings[0];
  const last = readings.at(-1);
  if (!first || !last || readings.length < FORECAST_READINGS || last.at - first.at < FORECAST_SPAN_MS || last.used <= first.used) return null;
  const at = last.at + ((limit - last.used) * (last.at - first.at)) / (last.used - first.used);
  return at > now && at - now <= FORECAST_AHEAD_MS ? at : null;
}
