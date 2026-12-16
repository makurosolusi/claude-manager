import { SUBMIT_PER_IP_PER_HOUR } from "./config.ts";

const WINDOW_MS = 3_600_000;
/** Most addresses tracked at once; rotating addresses cannot grow the map beyond this. */
export const MAX_TRACKED_KEYS = 10_000;

/** Sliding-window limiter per key. In memory: it resets on restart; the daily cap in SQL still bounds a flood. */
export function createRateLimiter(limit = SUBMIT_PER_IP_PER_HOUR, now: () => number = Date.now, maxKeys = MAX_TRACKED_KEYS) {
  const hits = new Map<string, number[]>();
  /** Makes room for one more key: drops keys whose hits all expired, then the oldest-inserted keys if still full. */
  const prune = (t: number) => {
    for (const [k, v] of hits) if (t - v[v.length - 1]! >= WINDOW_MS) hits.delete(k);
    for (const k of hits.keys()) {
      if (hits.size < maxKeys) break;
      hits.delete(k);
    }
  };
  return {
    /** Number of keys currently tracked. */
    size: () => hits.size,
    /** Records a hit and returns true when it is within the limit. */
    allow(key: string): boolean {
      const t = now();
      if (!hits.has(key) && hits.size >= maxKeys) prune(t);
      const recent = (hits.get(key) ?? []).filter((x) => t - x < WINDOW_MS);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      return true;
    },
    /** Milliseconds until the oldest hit of `key` leaves the window (0 when it is not limited). */
    retryAfterMs(key: string): number {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((x) => t - x < WINDOW_MS);
      return recent.length >= limit ? Math.max(recent[0]! + WINDOW_MS - t, 0) : 0;
    },
  };
}
