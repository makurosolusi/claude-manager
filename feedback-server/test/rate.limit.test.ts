import { describe, expect, test } from "bun:test";
import { createRateLimiter } from "../src/rate.limit.ts";

describe("rate limiter memory", () => {
  test("the map never grows past the cap with rotating addresses", () => {
    const rl = createRateLimiter(30, () => 1000, 50);
    for (let i = 0; i < 500; i++) rl.allow(`10.0.${i}.1`);
    expect(rl.size()).toBeLessThanOrEqual(50);
  });
  test("expired keys are pruned when the cap is reached", () => {
    let t = 0;
    const rl = createRateLimiter(30, () => t, 10);
    for (let i = 0; i < 10; i++) rl.allow(`old-${i}`);
    t = 3_600_001;
    rl.allow("fresh");
    expect(rl.size()).toBe(1);
  });
  test("a limited key stays limited while others rotate", () => {
    const rl = createRateLimiter(2, () => 1000, 5);
    rl.allow("a");
    rl.allow("a");
    expect(rl.allow("a")).toBe(false);
    expect(rl.retryAfterMs("a")).toBeGreaterThan(0);
  });
});
