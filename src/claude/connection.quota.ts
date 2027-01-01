import type { ConnCentralReading, ConnEntry, ConnProxyUsage, ConnQuotaReading, ConnUsage, ConnWindowKey, ConnWindowReading } from "./connections.types.ts";

// A proxy's own count of a token's quota, `GET {base}/v1/usage`. The token goes only into the x-api-key header, to the
// entry's own host; no body, header or error text of the call is ever logged.

export const USAGE_TIMEOUT_MS = 5_000;
const USAGE_MAX_BYTES = 64_000;
const HOUR_MS = 3_600_000;
/** The speed is that of the last hour, and needs readings at least this far apart. */
const PACE_WINDOW_MS = HOUR_MS;
const PACE_SPAN_MS = 5 * 60_000;
/** A forecast needs this many readings over at least this long, and is not given further ahead than `FORECAST_AHEAD_MS`. */
const FORECAST_READINGS = 3;
const FORECAST_SPAN_MS = 30 * 60_000;
const FORECAST_AHEAD_MS = 24 * 3_600_000;
/** More tokens than any quota has: a bigger number is not a count. */
const MAX_TOKENS = 1e15;
/** A window may be reported a little over full; further out is not a percentage. */
const MAX_UTILIZATION = 110;

/** One account on one route: the base URL without a trailing slash or `/v1`. */
export const routeOf = (e: ConnEntry): string => (e.baseUrl ?? "").replace(/\/+$/, "").replace(/\/v1$/, "");

export const CENTRAL_WINDOWS: readonly ConnWindowKey[] = ["fiveHour", "sevenDay"];
const WINDOW_MS: Record<ConnWindowKey, number> = { fiveHour: 5 * 3_600_000, sevenDay: 7 * 24 * 3_600_000 };

/** A central-account reading taken at `at` still says something: its window has not reset since (or cannot be that old). */
export const windowLive = (key: ConnWindowKey, w: ConnWindowReading & { at: string }, now: number): boolean =>
  w.resetsAt ? Date.parse(w.resetsAt) > now : now - Date.parse(w.at) < WINDOW_MS[key];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const within = (v: unknown, max: number): v is number => typeof v === "number" && v >= 0 && v <= max;

function tokenQuota({ used, limit, remaining }: Obj): ConnUsage | "unlimited" | null {
  if (!within(used, MAX_TOKENS)) return null;
  if (limit === "unlimited") return remaining === "unlimited" ? "unlimited" : null;
  return within(limit, MAX_TOKENS) && limit > 0 && within(remaining, MAX_TOKENS) ? { used, limit } : null;
}

function centralWindow(v: unknown): ConnWindowReading | null {
  const { utilization, resets_at } = obj(v) ?? {};
  if (!within(utilization, MAX_UTILIZATION)) return null;
  return { pct: Math.min(100, utilization), resetsAt: typeof resets_at === "string" && Number.isFinite(Date.parse(resets_at)) ? resets_at : null };
}

/**
 * The only place that knows the proxy's field names. `used`, `limit` and `remaining` are tokens (input and output, without
 * requests still running, so `used` is a lower bound); `limit` and `remaining` may be "unlimited". `upstream` is the
 * central Claude account behind the proxy, its `utilization` in percent. The token quota's own reset time is not reliable
 * and is not read. Whatever does not fit reads as unknown (never as 0); null when nothing at all does.
 */
export function parseUsage(body: unknown): ConnProxyUsage | null {
  const o = obj(body);
  if (!o) return null;
  const quota = tokenQuota(o);
  const upstream = obj(o.upstream);
  const central: ConnCentralReading = { fiveHour: centralWindow(upstream?.five_hour), sevenDay: centralWindow(upstream?.seven_day) };
  return quota || central.fiveHour || central.sevenDay ? { quota, central } : null;
}

/**
 * "unsupported": this address has no usage to tell (or the key is invalid). "paused": the admin paused the token (403) and
 * can lift that. "retry": it did not answer now.
 */
export type UsageAnswer = { usage: ConnProxyUsage } | "unsupported" | "paused" | "retry";

export async function fetchUsage(e: ConnEntry, o: { fetch?: typeof fetch } = {}): Promise<UsageAnswer> {
  if (!e.token || !e.baseUrl) return "unsupported";
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`${routeOf(e)}/v1/usage`, { headers: { "x-api-key": e.token }, redirect: "manual", signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
  } catch {
    return "retry"; // the error text may carry the request; it is not kept or logged
  }
  // 429 here means the user is blocked for another reason: a used-up key still answers 200.
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    if (res.status === 403) return "paused";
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
    const usage = parseUsage(JSON.parse(text));
    return usage ? { usage } : "unsupported";
  } catch {
    return "unsupported"; // not JSON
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

/** The readings of the last hour up to `latest`; after a drop of `used` (a reset) only what came after it. */
function lastHour(readings: readonly ConnQuotaReading[], latest: ConnQuotaReading, now: number): ConnQuotaReading[] {
  const points = [...readings.filter((r) => r.at < latest.at), latest].filter((r) => now - r.at <= PACE_WINDOW_MS);
  const reset = points.findLastIndex((p, i) => i > 0 && p.used < points[i - 1]!.used);
  return reset > 0 ? points.slice(reset) : points;
}

/** Tokens per hour over the last hour; null while the readings span too little time to tell, 0 when nothing was used. */
export function paceOf(readings: readonly ConnQuotaReading[], latest: ConnQuotaReading, now: number): number | null {
  const points = lastHour(readings, latest, now);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || last.at - first.at < PACE_SPAN_MS) return null;
  return ((last.used - first.used) * HOUR_MS) / (last.at - first.at);
}

/** When the quota runs out at that speed (ms epoch), for the warning: null when the readings are too few or it is far off. */
export function runsOutAt(readings: readonly ConnQuotaReading[], limit: number, now: number, latest = readings.at(-1)): number | null {
  if (!latest) return null;
  const points = lastHour(readings, latest, now);
  if (points.length < FORECAST_READINGS || latest.at - points[0]!.at < FORECAST_SPAN_MS) return null;
  const pace = paceOf(readings, latest, now);
  if (!pace) return null;
  const at = latest.at + ((limit - latest.used) * HOUR_MS) / pace;
  return at > now && at - now <= FORECAST_AHEAD_MS ? at : null;
}
