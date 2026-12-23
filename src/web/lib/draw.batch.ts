/** Longest wait for a frame, in ms: a hidden tab draws no frames, and its chat must still move on. */
export const FRAME_WAIT_MS = 100;

/** The clock `createBatch` waits with (tests pass their own). */
export interface FrameClock {
  frame(fn: () => void): number;
  cancelFrame(id: number): void;
  timer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
}
const PAGE_CLOCK: FrameClock = {
  frame: (fn) => requestAnimationFrame(fn), cancelFrame: (id) => cancelAnimationFrame(id),
  timer: (fn, ms) => setTimeout(fn, ms), clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export interface Batch<T> {
  /** Holds `item` until the next frame. */
  hold: (item: T) => void;
  /** Hands over what is held, and `item` after it, now. Whatever else changes the same state calls this first, so the order stays as it came. */
  flush: (...items: T[]) => void;
}

/** Gathers what arrives between two frames and hands it to `apply` once, in order: the screen cannot show more than that anyway. */
export function createBatch<T>(apply: (items: readonly T[]) => void, clock: FrameClock = PAGE_CLOCK): Batch<T> {
  let held: T[] = [];
  let waits: { frame: number; timer: unknown } | null = null;
  const flush = (...items: T[]) => {
    if (waits) { clock.cancelFrame(waits.frame); clock.clearTimer(waits.timer); waits = null; }
    const all = [...held, ...items];
    held = [];
    if (all.length) apply(all);
  };
  return {
    hold: (item) => {
      held.push(item);
      waits ??= { frame: clock.frame(() => flush()), timer: clock.timer(() => flush(), FRAME_WAIT_MS) };
    },
    flush,
  };
}
