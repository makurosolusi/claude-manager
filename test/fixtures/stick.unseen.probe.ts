// test-only: runs useStickToEnd on a minimal hook runtime whose setState applies updaters at the NEXT render, like React does
// whenever the component already has work queued. Run in its own process (it replaces "react"); exits 0 when the count is right.
import { mock } from "bun:test";

type Cell = { v: unknown; q: ((x: unknown) => unknown)[] };
let cells: Cell[] = [], refs: { current: unknown }[] = [], deps: (unknown[] | undefined)[] = [], memo: unknown[] = [];
let i = 0, r = 0, e = 0, c = 0, pending: (() => void)[] = [], dirty = false;
mock.module("react", () => ({
  useRef: (init: unknown) => (refs[r] ??= { current: init }, refs[r++]),
  useState: (init: unknown) => {
    const cell = (cells[i] ??= { v: init, q: [] });
    for (const u of cell.q.splice(0)) cell.v = u(cell.v); // lazy: runs now, after later statements of the earlier effect ran
    const mine = cell;
    i++;
    return [mine.v, (u: unknown) => { mine.q.push(typeof u === "function" ? (u as (x: unknown) => unknown) : () => u); dirty = true; }];
  },
  useCallback: (fn: unknown, d: unknown[]) => {
    const prev = memo[c] as { fn: unknown; d: unknown[] } | undefined;
    const keep = prev && prev.d.length === d.length && prev.d.every((x, k) => Object.is(x, d[k]));
    memo[c] = keep ? prev : { fn, d };
    return (memo[c++] as { fn: unknown }).fn;
  },
  useEffect: (fn: () => void, d?: unknown[]) => {
    const k = e++, prev = deps[k];
    if (d && prev && d.length === prev.length && d.every((x, j) => Object.is(x, prev[j]))) return;
    deps[k] = d;
    pending.push(fn);
  },
}));

(globalThis as any).document = { addEventListener() {}, removeEventListener() {} };
const { useStickToEnd } = await import("../../src/web/lib/stick.bottom.use.ts");
let out!: ReturnType<typeof useStickToEnd>;
let count = 5;
function render() {
  do {
    dirty = false; i = r = e = c = 0;
    out = useStickToEnd(count);
    for (const fn of pending.splice(0)) fn();
  } while (dirty);
}
render();
const el = { clientHeight: 400, scrollHeight: 4000, scrollTop: 0, firstElementChild: null, scrollTo() {} };
(out.ref as { current: unknown }).current = el;
out.onScroll(); // the reader is 3600 px above the end
render();
count = 8; // three messages arrive
render();
console.log(JSON.stringify({ atBottom: out.atBottom, unseen: out.unseen }));
process.exit(out.atBottom === false && out.unseen === 3 ? 0 : 1);
