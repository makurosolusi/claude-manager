import { SUBMIT_PER_IP_PER_HOUR } from "./config.ts";

const WINDOW_MS = 3_600_000;

/** Sliding-window limiter per key. In memory: it resets on restart; the daily cap in SQL still bounds a flood. */
export function createRateLimiter(limit = SUBMIT_PER_IP_PER_HOUR, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return {
    /** Records a hit and returns true when it is within the limit. */
    allow(key: string): boolean {
      const t = now();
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
