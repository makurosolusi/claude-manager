// test-only: a minimal hook runtime whose setState applies updaters at the NEXT render, like React does whenever the component
// already has work queued. It replaces "react", so use it only in a probe that runs in its own process.
import { mock } from "bun:test";

type Cell = { v: unknown; q: ((x: unknown) => unknown)[] };
const cells: Cell[] = [], refs: { current: unknown }[] = [], deps: (unknown[] | undefined)[] = [], memo: { fn: unknown; d: unknown[] }[] = [];
type Subscribe = (changed: () => void) => () => void;
const stores: { subscribe: Subscribe; off: () => void; seen: unknown }[] = [];
let i = 0, r = 0, e = 0, c = 0, s = 0, pending: (() => void)[] = [], layout: (() => void)[] = [], dirty = false;
const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, k) => Object.is(x, b[k]));

mock.module("react", () => ({
  useRef: (init: unknown) => (refs[r] ??= { current: init }, refs[r++]),
  useState: (init: unknown) => {
    const cell = (cells[i++] ??= { v: typeof init === "function" ? init() : init, q: [] });
    for (const u of cell.q.splice(0)) cell.v = u(cell.v); // lazy: runs now, after later statements of the earlier effect ran
    return [cell.v, (u: unknown) => { cell.q.push(typeof u === "function" ? (u as (x: unknown) => unknown) : () => u); dirty ||= typeof u === "function" || !Object.is(u, cell.v); }];
  },
  useCallback: (fn: unknown, d: unknown[]) => {
    const prev = memo[c];
    if (!prev || !same(prev.d, d)) memo[c] = { fn, d };
    return memo[c++]!.fn;
  },
  useEffect: (fn: () => void, d?: unknown[]) => {
    const k = e++, prev = deps[k];
    if (d && prev && same(d, prev)) return;
    deps[k] = d;
    pending.push(fn);
  },
  // Like useEffect, but before every useEffect of the same render.
  useLayoutEffect: (fn: () => void, d?: unknown[]) => {
    const k = e++, prev = deps[k];
    if (d && prev && same(d, prev)) return;
    deps[k] = d;
    layout.push(fn);
  },
  // Subscribes after the render, like an effect, and again only for a new `subscribe`; a changed snapshot renders again.
  useSyncExternalStore: (subscribe: Subscribe, snapshot: () => unknown) => {
    const k = s++, value = snapshot(), held = stores[k];
    if (held) held.seen = value;
    if (held?.subscribe !== subscribe) pending.push(() => {
      stores[k]?.off();
      const next = { subscribe, off: () => {}, seen: value };
      const changed = () => { dirty ||= !Object.is(next.seen, snapshot()); };
      stores[k] = next;
      next.off = subscribe(changed);
      changed(); // it may have moved between the render and here
    });
    return value;
  },
}));

/** He leaves the page: the next `render` is a new mount. */
export function unmount(): void {
  cells.length = refs.length = deps.length = memo.length = pending.length = layout.length = 0;
}

/** Renders `hook` until no state change is left and returns its last value. */
export function render<T>(hook: () => T): T {
  let out: T;
  do {
    dirty = false; i = r = e = c = s = 0;
    out = hook();
    for (const fn of [...layout.splice(0), ...pending.splice(0)]) fn();
  } while (dirty);
  return out;
}
