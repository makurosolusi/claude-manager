import { beforeEach, expect, test } from "bun:test";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import { advance, fx, LOUD, QUIET, setup, useConversationFakes } from "./conversation.harness.ts";

// T-913: in a hidden tab Chrome runs timers at most once a second. The detector's tick is a setInterval, so its turn end must still come
// within a tick of the pause, not stall or fire early.

useConversationFakes();

const THROTTLE_MS = 1000;
const g = globalThis as Record<string, unknown>;
beforeEach(() => {
  const inner = g.setInterval as (fn: () => void, ms?: number) => number;
  g.setInterval = (fn: () => void, ms?: number) => inner(fn, Math.max(ms ?? 0, THROTTLE_MS)); // a background tab's throttled timers
});

test("throttled to one tick a second, the pause countdown still ends the turn within a tick", async () => {
  const h = setup();
  h.c.start();
  await advance(0);
  expect(h.state()).toBe("listening");
  fx.level = LOUD;
  await advance(2500);
  expect(h.state()).toBe("hearing");
  fx.level = QUIET;
  const quietAt = fx.now;
  while (h.sent.length === 0 && fx.now - quietAt < CONV.END_SILENCE_MS + 3 * THROTTLE_MS) await advance(100);
  expect(h.sent).toEqual(["hello there"]);
  const took = fx.now - quietAt;
  expect(took).toBeGreaterThanOrEqual(CONV.END_SILENCE_MS - THROTTLE_MS); // the last loud reading may be up to a tick before quietAt
  expect(took).toBeLessThanOrEqual(CONV.END_SILENCE_MS + THROTTLE_MS + 100);
  expect(h.pauses.some((n) => n !== null)).toBe(true); // the countdown showed
  h.c.stop();
  await advance(0);
});
