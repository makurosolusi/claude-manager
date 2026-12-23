// Tables and code blocks of a long chat find their faded edges without a layout of the page for each of them (#380).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { CodeScroll } from "../src/web/components/code.scroll.tsx";
import { ScrollFade } from "../src/web/components/ui/scroll.fade.tsx";
import { installTinyDom, layout, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); }); // React's own scheduler still looks at `window` once after the last unmount

const boxes = (code = "wide") => <><ScrollFade><i>wide</i></ScrollFade><CodeScroll code={code} tools={(wrap) => <div>{wrap}</div>} /></>;

/** Runs `body` with this ResizeObserver and every box 300 px wide inside 100 px (0 while `hidden`); `reads` counts how often one was measured. */
async function withBoxes(observer: unknown, body: (at: { hidden: boolean; reads: number }, show: (code?: string) => void, html: () => Promise<string>) => Promise<void>): Promise<void> {
  const at = { hidden: false, reads: 0 };
  const old = { ...layout };
  const was = globalThis.ResizeObserver;
  const use = (v: unknown) => Object.defineProperty(globalThis, "ResizeObserver", { value: v, configurable: true, writable: true });
  Object.assign(layout, { scrollWidth: () => { at.reads++; return at.hidden ? 0 : 300; }, clientWidth: () => (at.hidden ? 0 : 100) });
  use(observer);
  const box = tinyBox();
  const root = createRoot(box);
  try {
    // What an effect sets is drawn a moment later.
    await body(at, (code) => flushSync(() => root.render(boxes(code))), async () => { await Bun.sleep(20); return markupOf(box); });
  } finally {
    flushSync(() => root.unmount());
    use(was);
    Object.assign(layout, old);
  }
}

test("they wait for the observer: on opening, when they start hidden, and when the code grows", async () => {
  /** The observers that watch a box now, each with what it calls. */
  const watching = new Map<object, () => void>();
  let made = 0;
  const Observer = class { constructor(private fn: () => void) { made++; } observe() { watching.set(this, this.fn); } unobserve() {} disconnect() { watching.delete(this); } };
  const told = () => flushSync(() => { for (const fn of [...watching.values()]) fn(); });
  await withBoxes(Observer, async (at, show, html) => {
    at.hidden = true;
    show();
    expect(at.reads).toBe(0);
    told();
    expect(await html()).not.toContain("Wrap lines");
    at.hidden = false; // the fold opens
    told();
    expect(await html()).toContain("Wrap lines");
    const reads = at.reads;
    const before = made;
    show("wide\nand growing");
    expect(at.reads).toBe(reads);
    expect([made - before, watching.size]).toEqual([1, 2]); // a new watch on the grown code, which tells anew; the old one is gone
  });
  expect(watching.size).toBe(0);
});

test("without an observer they are measured at once", async () => {
  await withBoxes(undefined, async (at, show, html) => {
    show();
    expect(at.reads).toBe(2);
    expect(await html()).toContain("Wrap lines");
  });
});
