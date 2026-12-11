import { RATE_LIMIT_PER_HOUR } from "./config.ts";

const WINDOW_MS = 3_600_000;

/** Sliding-window limiter per key. ponytail: in memory, resets on restart; persist in sqlite if abuse shows up. */
export function createRateLimiter(limit = RATE_LIMIT_PER_HOUR, now: () => number = Date.now) {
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
  };
}
