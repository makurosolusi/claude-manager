/** The slice of `document` the poller needs (injectable for tests). */
export interface PollDoc {
  visibilityState: string;
  addEventListener(type: "visibilitychange", fn: () => void): void;
  removeEventListener(type: "visibilitychange", fn: () => void): void;
}

/** The timer pair the poller schedules with (injectable, so tests drive the clock instead of racing it). */
export interface PollTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMERS: PollTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/**
 * Runs `fn` every `ms` (a number or a getter, read before each wait) only while the tab is visible.
 * A hidden tab stops the timer; becoming visible again runs `fn` at once and restarts it. The next wait
 * begins after an async `fn` settles, so slow requests never stack. Returns the stop function.
 * `fn` is not called on start: callers do their own first load.
 */
export function startVisiblePoll(fn: () => unknown, ms: number | (() => number), doc: PollDoc = document, timers: PollTimers = REAL_TIMERS): () => void {
  let timer: unknown;
  let inflight = false;
  let live = true;
  const visible = () => doc.visibilityState === "visible";
  const clear = () => { if (timer !== undefined) timers.clear(timer); timer = undefined; };
  const arm = () => { clear(); timer = timers.set(tick, typeof ms === "function" ? ms() : ms); };
  function tick() {
    clear();
    inflight = true;
    new Promise((resolve) => resolve(fn()))
      .catch((e: unknown) => console.warn(`poll failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { inflight = false; if (live && visible()) arm(); });
  }
  const onChange = () => {
    if (!visible()) clear();
    else if (!inflight && timer === undefined) tick();
  };
  if (visible()) arm();
  doc.addEventListener("visibilitychange", onChange);
  return () => { live = false; clear(); doc.removeEventListener("visibilitychange", onChange); };
}
