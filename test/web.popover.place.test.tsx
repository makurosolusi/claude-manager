import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Popover } from "../src/web/components/ui/popover.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// The panel of an open popover, grown under a stand-in ResizeObserver: the tiny page has no layout, so sizes are set here.

interface Node { childNodes: Node[]; getAttribute?(k: string): string | null }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const undo: (() => void)[] = [];
const g = globalThis as unknown as Record<string, unknown>;
let resized: (() => void) | null = null;
/** The button near the bottom edge, or near the top one. */
let button = { top: 0, bottom: 0, left: 500, right: 600 };

beforeAll(() => {
  undo.push(installTinyDom());
  const old = { CSS: g.CSS, innerWidth: g.innerWidth, innerHeight: g.innerHeight, querySelector: document.querySelector };
  Object.assign(g, { CSS: { escape: (s: string) => s }, innerWidth: 1000, innerHeight: 800 });
  document.querySelector = (() => ({ getBoundingClientRect: () => button, focus() {} })) as unknown as typeof document.querySelector;
  undo.push(() => {
    document.querySelector = old.querySelector;
    Object.assign(g, { CSS: old.CSS, innerWidth: old.innerWidth, innerHeight: old.innerHeight });
  });
});
afterAll(async () => {
  await Bun.sleep(20); // React's last scheduled work still needs the tiny page
  for (const u of undo.reverse()) u();
});

/** Draws a popover and opens it with a panel `content` px high; `grow` changes that and reports the resize. */
function opened(content: number) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(<Popover label="Update" align="end" trigger={(p) => <button type="button" {...p}>b</button>}>x</Popover>));
  const el = all(box as unknown as Node).find((n) => n.getAttribute?.("role") === "dialog") as unknown as HTMLElement;
  let natural = content;
  let writes = 0;
  const style: Record<string, string> = {};
  const height = () => Math.min(natural, style.maxHeight ? parseFloat(style.maxHeight) : Infinity);
  Object.defineProperties(el, {
    style: { value: new Proxy(style, { set: (t, k: string, v: string) => { writes++; t[k] = v; return true; } }) },
    offsetWidth: { get: () => 288 }, offsetHeight: { get: height }, clientHeight: { get: height }, scrollHeight: { get: () => natural },
  });
  const props = Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as { onToggle: (e: object) => void };
  flushSync(() => props.onToggle({ newState: "open", currentTarget: Object.assign(el, { contains: () => true }) }));
  return { style, height, writes: () => writes, grow: (to: number) => { natural = to; resized?.(); }, close: () => flushSync(() => root.unmount()) };
}

const watch = () => {
  const old = g.ResizeObserver;
  g.ResizeObserver = class { constructor(fn: () => void) { resized = fn; } observe() {} disconnect() { resized = null; } };
  return () => { g.ResizeObserver = old; };
};

const bottom = (p: ReturnType<typeof opened>) => parseFloat(p.style.top!) + p.height();

test("a panel that grows above its button keeps its lower edge 4 px above it, and the same size places nothing", () => {
  const restore = watch();
  button = { top: 770, bottom: 796, left: 500, right: 600 };
  const p = opened(60);
  expect(bottom(p)).toBe(766);
  const writes = p.writes();
  p.grow(60);
  expect(p.writes()).toBe(writes);
  p.grow(180);
  expect(bottom(p)).toBe(766);
  p.close();
  expect(resized).toBeNull();
  restore();
});

test("a panel below its button stays below while there is room, and flips above when there is none", () => {
  const restore = watch();
  button = { top: 100, bottom: 126, left: 500, right: 600 };
  const stays = opened(60);
  stays.grow(300);
  expect(stays.style.top).toBe("130px");
  stays.close();

  button = { top: 500, bottom: 526, left: 500, right: 600 };
  const flips = opened(60);
  expect(flips.style.top).toBe("530px");
  flips.grow(400);
  expect(bottom(flips)).toBe(496);
  flips.close();
  restore();
});

test("without ResizeObserver it is placed on open and nothing throws", () => {
  const old = g.ResizeObserver;
  g.ResizeObserver = undefined;
  button = { top: 770, bottom: 796, left: 500, right: 600 };
  const p = opened(60);
  expect(bottom(p)).toBe(766);
  p.close();
  g.ResizeObserver = old;
});
