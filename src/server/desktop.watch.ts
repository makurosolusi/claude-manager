import type { Helper } from "../desktop/desktop.client.ts";

// Since when the helper watches the owner's hand. It stops 130 s after its last request (native/desktop/Tap.swift, actionSeconds) and
// tells nobody, so that it is connected proves nothing.

/** Shorter than the helper's own time, for what a request and its answer take. */
const WATCH_MS = 120_000;

export function createWatch(now: () => number) {
  let by: Helper | null = null, from = 0, until = 0;
  return {
    /** This helper did what was asked at `at`. A refused request proves nothing: it may have ended before the watch began. */
    heard(helper: Helper, at: number): void {
      if (by !== helper || at >= until) [by, from, until] = [helper, at, 0];
      until = Math.max(until, at + WATCH_MS);
    },
    /** The start of the watch that still goes on without a gap; null: he is not watched now, or the clock was set back behind the last request. */
    since: (helper: Helper | null): number | null => (helper !== null && helper === by && now() >= until - WATCH_MS && now() < until ? from : null),
  };
}
