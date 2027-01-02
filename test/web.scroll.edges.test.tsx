// A shortened card fades only an edge that hides more of it (T-2786). test-only fixtures
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement, type RefObject } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useScrollEdges } from "../src/web/lib/scroll.edges.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const g = globalThis as unknown as Record<string, unknown>;
let restore = () => {};
let real: Record<string, unknown> = {};
let page: Root | null = null;

beforeAll(() => { restore = installTinyDom(); real = { ResizeObserver: g.ResizeObserver, MutationObserver: g.MutationObserver }; });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { flushSync(() => page?.unmount()); page = null; Object.assign(g, real); });

function card() {
  const marks = new Set<string>();
  const scrolls = new Set<() => void>();
  const el = {
    scrollTop: 0, scrollHeight: 100, clientHeight: 100, children: [{ id: "a" }] as object[],
    setAttribute: (k: string) => void marks.add(k), removeAttribute: (k: string) => void marks.delete(k),
    addEventListener: (_: string, fn: () => void) => void scrolls.add(fn), removeEventListener: (_: string, fn: () => void) => void scrolls.delete(fn),
  };
  return { el, scrolls, marks: () => [...marks].sort(), scroll: (top: number) => { el.scrollTop = top; for (const fn of scrolls) fn(); } };
}

function observers() {
  const sizes = { seen: new Set<object>(), fire: () => {} };
  const parts = { watching: false, fire: () => {} };
  g.ResizeObserver = class { constructor(fn: () => void) { sizes.fire = fn; } observe(e: object) { sizes.seen.add(e); } disconnect() { sizes.seen.clear(); } };
  g.MutationObserver = class { constructor(fn: () => void) { parts.fire = fn; } observe() { parts.watching = true; } disconnect() { parts.watching = false; } };
  return { sizes, parts };
}

const Probe = ({ at, on }: { at: RefObject<HTMLElement | null>; on: boolean }) => { useScrollEdges(at, on); return null; };
function mount(el: object) {
  page = createRoot(tinyBox());
  const at = { current: el as HTMLElement };
  const draw = (on: boolean) => flushSync(() => page!.render(createElement(Probe, { at, on })));
  draw(true);
  return draw;
}

test("content that fits has no mark; scrolling marks the bottom, both, then the top only", () => {
  observers();
  const c = card();
  mount(c.el);
  expect(c.marks()).toEqual([]);
  c.el.scrollHeight = 300;
  c.scroll(0);
  expect(c.marks()).toEqual(["data-below"]);
  c.scroll(100);
  expect(c.marks()).toEqual(["data-above", "data-below"]);
  c.scroll(199); // a rounded position at the very end
  expect(c.marks()).toEqual(["data-above"]);
});

test("content that grows or arrives is measured without a scroll", () => {
  const { sizes, parts } = observers();
  const c = card();
  mount(c.el);
  expect([...sizes.seen]).toEqual([c.el, ...c.el.children]);
  c.el.scrollHeight = 300;
  sizes.fire();
  expect(c.marks()).toEqual(["data-below"]);
  c.el.scrollHeight = 100;
  const added = { id: "b" };
  c.el.children.push(added);
  parts.fire();
  expect(sizes.seen.has(added)).toBe(true);
  expect(c.marks()).toEqual([]);
});

test("switched off, the marks, the listener and the observers are gone", () => {
  const { sizes, parts } = observers();
  const c = card();
  c.el.scrollHeight = 300;
  c.el.scrollTop = 50;
  const draw = mount(c.el);
  expect(c.marks()).toEqual(["data-above", "data-below"]);
  draw(false);
  expect(c.marks()).toEqual([]);
  expect(c.scrolls.size).toBe(0);
  expect(sizes.seen.size).toBe(0);
  expect(parts.watching).toBe(false);
});

test("without the observers it still measures at the start and on scroll", () => {
  g.ResizeObserver = undefined;
  g.MutationObserver = undefined;
  const c = card();
  c.el.scrollHeight = 300;
  mount(c.el);
  expect(c.marks()).toEqual(["data-below"]);
  c.scroll(200);
  expect(c.marks()).toEqual(["data-above"]);
});
