import { afterAll, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useLastLooked } from "../src/web/components/activity.seen.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const kept = new Map<string, string>();
const realStore = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let restore = () => {};
beforeAll(() => {
  restore = installTinyDom();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  if (realStore) Object.defineProperty(globalThis, "localStorage", realStore);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
  restore();
});

/** One visit of the page: what it was told at the start, then leaving it. `whileOpen` runs before it is left. */
async function visit(all = true, whileOpen: () => Promise<void> = async () => {}): Promise<string | null> {
  const seen: (string | null)[] = [];
  function Page() {
    seen.push(useLastLooked(all));
    return null;
  }
  const root = createRoot(tinyBox());
  flushSync(() => root.render(createElement(Page)));
  await Bun.sleep(10);
  await whileOpen();
  flushSync(() => root.unmount());
  await Bun.sleep(10);
  return seen.at(-1)!;
}

test("the first visit has no last look; leaving keeps one for the next visit", async () => {
  expect(await visit()).toBeNull();
  const left = [...kept.values()][0]!;
  expect(Date.parse(left)).toBeGreaterThan(Date.now() - 5_000);
  expect(await visit()).toBe(left);
});

test("only the All tab counts as a look", async () => {
  kept.clear();
  await visit(false);
  expect(kept.size).toBe(0);
});

/** The tab goes to the background or comes back. */
function show(state: "visible" | "hidden") {
  Object.assign(document, { visibilityState: state });
  onVisibility?.();
}
let onVisibility: (() => void) | undefined;

test("a tab left in the background is seen only up to when it was last visible", async () => {
  kept.clear();
  const add = document.addEventListener;
  document.addEventListener = ((type: string, fn: () => void) => { if (type === "visibilitychange") onVisibility = fn; }) as never;
  try {
    let hiddenAt = 0;
    await visit(true, async () => {
      show("hidden");
      hiddenAt = Date.now();
      await Bun.sleep(30);
    });
    expect(Date.parse([...kept.values()][0]!)).toBeLessThanOrEqual(hiddenAt);
    // Opened in the background and closed without ever being looked at.
    kept.clear();
    await visit();
    expect(kept.size).toBe(0);
  } finally {
    document.addEventListener = add;
    Object.assign(document, { visibilityState: "visible" });
  }
});
