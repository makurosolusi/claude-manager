import { useSyncExternalStore } from "react";
import { startVisiblePoll } from "./poll.visible.ts";

/** Refresh period for relative timestamps ("5m ago"). */
export const NOW_TICK_MS = 30_000;
/** Refresh period for second-granularity ages ("Synced 3s ago" in the header). */
export const SECOND_TICK_MS = 1_000;

interface Clock {
  now: number;
  /** Stops the shared timer; set while at least one subscriber exists. */
  timer: (() => void) | undefined;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
}

// One shared interval per tick period, so N subscribers on the same period cost one timer.
const clocks = new Map<number, Clock>();

function clockFor(tickMs: number): Clock {
  let c = clocks.get(tickMs);
  if (c) return c;
  const clock: Clock = {
    now: Date.now(),
    timer: undefined,
    listeners: new Set(),
    subscribe(listener) {
      clock.listeners.add(listener);
      if (!clock.timer) clock.now = Date.now(); // idle since last unsubscribe: don't start from a stale value
      // Paused while the tab is hidden; one tick on return brings "5m ago" up to date.
      clock.timer ??= startVisiblePoll(() => {
        clock.now = Date.now();
        for (const l of clock.listeners) l();
      }, tickMs);
      return () => {
        clock.listeners.delete(listener);
        if (clock.listeners.size === 0) {
          clock.timer?.();
          clock.timer = undefined;
        }
      };
    },
  };
  clocks.set(tickMs, clock);
  return clock;
}

/** Current epoch ms, re-rendering every `tickMs` via one interval shared by all callers of that period. */
export function useNow(tickMs: number = NOW_TICK_MS): number {
  const clock = clockFor(tickMs);
  return useSyncExternalStore(clock.subscribe, () => clock.now, () => serverNow(clock)); // server snapshot: lets components render with react-dom/server (tests)
}

/** A server render never subscribes, so an idle clock would keep the time it was created; read the current time instead. */
function serverNow(clock: Clock): number {
  if (!clock.timer) clock.now = Date.now();
  return clock.now;
}
