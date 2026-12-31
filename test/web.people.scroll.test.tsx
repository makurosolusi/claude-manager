// When a message counts as read: the box stands in a column that scrolls by itself, so it can be out of sight while the page is in front.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement as h } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { coveredBelow, useChatScroll } from "../src/web/lib/people.scroll.ts";
import type { ShownMessage } from "../src/web/lib/people.text.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

type El = HTMLElement & { nodeType: number };
interface Rect { left: number; right: number; top: number; bottom: number; width: number; height: number }
const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height, right: left + width, bottom: top + height });

// A window of 1200 x 800, in it a column from 100 to 700, in that the box: 400 px high, 100 px a message.
const WINDOW = { width: 1200, height: 800 }, COLUMN = rect(200, 100, 400, 600), BOX_PX = 400, ROW_PX = 100;
const IN_SIGHT = 200, WAIT_MS = 300;
const place = { top: IN_SIGHT, left: 200, columnClips: true, fixed: false, /** Empty room or a date before the message with this index. */ gap: { before: 0, px: 0 } };

const under = (el: El): El[] => [...el.childNodes as unknown as El[]].flatMap((c) => [c, ...under(c)]);
const kids = (el: El, attr: string) => under(el).filter((x) => x.nodeType === 1 && x.getAttribute(attr) !== null);
const isLog = (el: El) => el.getAttribute("role") === "log";
const logOf = (el: El): El | null => { for (let x: El | null = el; x; x = x.parentNode as El | null) if (isLog(x)) return x; return null; };
function rectOf(el: El): Rect {
  if (el.getAttribute("data-column") !== null) return COLUMN;
  const box = rect(place.left, place.top, 400, BOX_PX);
  const log = logOf(el);
  if (log && el.getAttribute("data-section") !== null) return rect(place.left, place.top - log.scrollTop, 400, log.scrollHeight);
  if (log && el.getAttribute("data-day") !== null) return rect(place.left, Math.max(place.top + 12 - log.scrollTop, place.top + 8), 80, 24); // 12 px margin, sticks 8 px under the edge
  const at = log && !isLog(el) ? kids(log, "data-seq").indexOf(el) : -1;
  return at < 0 ? box : rect(place.left, place.top + at * ROW_PX + (at >= place.gap.before ? place.gap.px : 0) - log!.scrollTop, 400, ROW_PX);
}

/** Tells as the browser does: once at the start, then whenever the part in sight passes a threshold. */
class Sight {
  static all: Sight[] = [];
  gone = false;
  private targets: El[] = [];
  private step = -1;
  constructor(private readonly tell: () => void, readonly options: { threshold: number[] }) { Sight.all.push(this); }
  observe(el: El) { this.targets.push(el); queueMicrotask(() => this.check()); }
  disconnect() { this.gone = true; }
  check() {
    if (this.gone) return;
    const r = rectOf(this.targets[0]!);
    const [from, to] = place.columnClips && !place.fixed ? [COLUMN.top, COLUMN.bottom] : [0, WINDOW.height];
    const ratio = Math.max(0, Math.min(r.bottom, to, WINDOW.height) - Math.max(r.top, from, 0)) / r.height;
    const step = ratio === 0 ? 0 : this.options.threshold.filter((t) => ratio >= t).length;
    if (step !== this.step) { this.step = step; this.tell(); }
  }
}

let restore = () => {};
let undo: (() => void)[] = [];
let root: Root | null = null;
let front = true;
const listeners = new Set<() => void>();
const put = (o: object, name: string, d: PropertyDescriptor) => {
  const old = Object.getOwnPropertyDescriptor(o, name);
  Object.defineProperty(o, name, { configurable: true, ...d });
  undo.push(() => { if (old) Object.defineProperty(o, name, old); else delete (o as Record<string, unknown>)[name]; });
};
const fn = (o: object, name: string, value: unknown) => put(o, name, { value, writable: true });
beforeAll(() => {
  restore = installTinyDom();
  const proto = Object.getPrototypeOf(tinyBox()) as object;
  put(proto, "dataset", { get(this: El) { return { seq: this.getAttribute("data-seq") }; } });
  put(proto, "parentElement", { get(this: El) { return this.parentNode; } });
  put(proto, "scrollHeight", { get(this: El) { return kids(this, "data-seq").length * ROW_PX; }, set() {} });
  put(proto, "clientHeight", { get: () => BOX_PX, set() {} });
  fn(proto, "querySelectorAll", function (this: El, s: string) { return kids(this, s.slice(1, -1)); });
  fn(proto, "querySelector", function (this: El, s: string) { return kids(this, "data-seq").find((x) => s === `[data-seq="${x.getAttribute("data-seq")}"]`) ?? null; });
  fn(proto, "scrollTo", function (this: El, o: { top: number }) { this.scrollTop = Math.max(0, o.top - BOX_PX); });
  fn(proto, "getBoundingClientRect", function (this: El) { return rectOf(this); });
  const create = document.createElement.bind(document);
  fn(document, "createElement", (name: string) => {
    const el = create(name);
    for (const k of ["scrollHeight", "clientHeight"]) delete (el as unknown as Record<string, unknown>)[k]; // its own fixed 0 hides the layout above
    return el;
  });
  fn(document, "hasFocus", () => front);
  fn(globalThis, "innerWidth", WINDOW.width);
  fn(globalThis, "innerHeight", WINDOW.height);
  fn(globalThis, "getComputedStyle", (el: El) => {
    const overflow = isLog(el) || (el.getAttribute("data-column") !== null && place.columnClips) ? "auto" : "visible";
    return { overflowX: overflow, overflowY: overflow, position: place.fixed && el.getAttribute("data-layer") !== null ? "fixed" : "static" };
  });
  fn(globalThis, "addEventListener", (name: string, f: () => void) => { if (name === "focus") listeners.add(f); });
  fn(globalThis, "removeEventListener", (_: string, f: () => void) => listeners.delete(f));
  fn(globalThis, "IntersectionObserver", Sight);
});
beforeEach(() => { front = true; Sight.all = []; Object.assign(place, { top: IN_SIGHT, left: 200, columnClips: true, fixed: false, gap: { before: 0, px: 0 } }); });
afterEach(() => { if (root) flushSync(() => root!.unmount()); root = null; });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  for (const f of undo.reverse()) f();
  undo = [];
  restore();
});

const range = (n: number): ShownMessage[] => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), mine: false, seq: i + 1, at: 1, kind: "msg", text: "x", quote: null, file: null, state: null }));
interface Told { messages: ShownMessage[]; firstUnread: number | null; unread?: boolean; loaded: boolean }

function room(o: Partial<Told> = {}) {
  const seen: number[] = [];
  const now = { unseen: -1 };
  const onSeen = (seq: number) => { seen.push(seq); }, onOlder = () => {};
  const Room = (p: Told) => {
    const s = useChatScroll({ ...p, more: false, older: false, onOlder, onSeen });
    now.unseen = s.unseen;
    return h("div", { "data-column": "" }, h("div", { "data-layer": "" }, h("div", { ref: s.box, role: "log", onScroll: s.onScroll }, h("div", { ref: s.inner }, h("div", { "data-section": "" }, h("h3", { "data-day": "" }), p.messages.map((m) => h("p", { key: m.seq, "data-seq": m.seq })))))));
  };
  let told: Told = { messages: range(5), firstUnread: null, loaded: true, ...o };
  const draw = (more: Partial<Told> = {}) => { told = { ...told, ...more }; flushSync(() => root!.render(h(Room, told))); };
  const box = tinyBox() as El;
  root = createRoot(box);
  draw();
  return { box, seen, now, draw, wait: () => Bun.sleep(WAIT_MS), async moveTo(top: number) { place.top = top; for (const s of Sight.all) s.check(); await Bun.sleep(WAIT_MS); flushSync(() => {}); } };
}

describe("unread", () => {
  test("in sight, page in front, no first unread message known: the newest is read", async () => {
    const r = room({ unread: true });
    await r.wait();
    expect(r.seen).toEqual([5]);
  });
  test("nothing unread and no mark: nothing goes out, not when it moves either", async () => {
    const r = room({ unread: false });
    await r.wait();
    await r.moveTo(900);
    await r.moveTo(IN_SIGHT);
    expect(r.seen).toEqual([]);
  });
  test("it turns unread with the same messages: read then", async () => {
    const r = room({ unread: false });
    await r.wait();
    expect(r.seen).toEqual([]);
    r.draw({ unread: true });
    await r.wait();
    expect(r.seen).toEqual([5]);
  });
  test("the first page comes later: read once it is there; an empty conversation has nothing to read", async () => {
    const r = room({ unread: true, loaded: false, messages: [] });
    await r.wait();
    r.draw({ loaded: true });
    await r.wait();
    expect(r.seen).toEqual([]);
    r.draw({ messages: range(3) });
    await r.wait();
    expect(r.seen).toEqual([3]);
  });
  test("page not in front: nothing; on return it is read", async () => {
    front = false;
    const r = room({ unread: true });
    await r.wait();
    expect(r.seen).toEqual([]);
    front = true;
    for (const f of listeners) f();
    await r.wait();
    expect(r.seen).toEqual([5]);
  });
});

describe("out of sight", () => {
  for (const [name, top, columnClips] of [["below the window", 900, false], ["above the window", -500, false], ["scrolled out inside the column, though in the window", 720, true], ["only 20 px left", 680, true]] as const) {
    test(`${name}: nothing is read; scrolled back: once, without another message`, async () => {
      Object.assign(place, { top, columnClips });
      const r = room({ unread: true });
      await r.wait();
      expect(r.seen).toEqual([]);
      await r.moveTo(IN_SIGHT);
      expect(r.seen).toEqual([5]);
    });
  }
  test("beside the window: nothing is read", async () => {
    Object.assign(place, { left: 1190, columnClips: false });
    const r = room({ unread: true });
    await r.wait();
    expect(r.seen).toEqual([]);
  });
  test("a message that comes while it is scrolled away is not read", async () => {
    const r = room({ unread: true });
    await r.wait();
    await r.moveTo(720);
    r.draw({ messages: range(6) });
    await r.wait();
    expect(r.seen).toEqual([5]);
  });
  test("only the upper half in sight: up to the last message above that edge", async () => {
    for (const [top, columnClips] of [[500, true], [600, false]] as const) { // cut by the column, cut by the window
      Object.assign(place, { top, columnClips });
      const r = room({ unread: true });
      await r.wait();
      expect(r.seen).toEqual([3]); // the box shows 2 to 5, its upper half 2 and 3
      flushSync(() => root!.unmount());
    }
    root = null;
  });
  test("only empty room or a date in sight: nothing is read", async () => {
    for (const [top, messages, gap] of [[500, range(1), { before: 0, px: 300 }], [660, range(5), { before: 2, px: 100 }]] as const) {
      Object.assign(place, { top, gap });
      const r = room({ unread: true, messages: [...messages] });
      if (gap.before) kids(r.box, "role")[0]!.scrollTop = 200; // right under the second message
      await r.wait();
      expect(r.seen).toEqual([]);
      flushSync(() => root!.unmount());
    }
    root = null;
  });
  test("a layer over the page is not cut by the column it is written in", async () => {
    Object.assign(place, { top: 20, fixed: true });
    const r = room({ unread: true, messages: range(4) });
    await r.wait();
    expect(r.seen).toEqual([4]);
    await r.moveTo(-340); // 60 px in sight, all of it over the column's upper edge
    expect(r.seen).toEqual([4, 4]);
  });
});

describe("the private chat between people, which passes no `unread`", () => {
  test("in sight: read from the first unread message on, never without one", async () => {
    const r = room({ firstUnread: 4 });
    await r.wait();
    expect(new Set(r.seen)).toEqual(new Set([5]));
    flushSync(() => root!.unmount());
    const none = room();
    await none.wait();
    await none.moveTo(900);
    await none.moveTo(IN_SIGHT);
    expect(none.seen).toEqual([]);
  });
  test("out of sight: not read, and still counted as new", async () => {
    place.top = 720;
    const r = room({ firstUnread: 4, messages: range(12) });
    await r.wait();
    flushSync(() => {});
    expect(r.seen).toEqual([]);
    expect(r.now.unseen).toBe(9);
    await r.moveTo(IN_SIGHT);
    expect(r.seen).toEqual([7]); // opened at 4, with 72 px over it
    expect(r.now.unseen).toBe(5);
  });
});

describe("the date over the messages", () => {
  const parts = (r: ReturnType<typeof room>) => {
    const log = kids(r.box, "role")[0]!, date = kids(r.box, "data-day")[0]!;
    const { onScroll } = Object.entries(log).find(([k]) => k.startsWith("__reactProps$"))![1] as { onScroll: () => void };
    return { log, drawn: () => date.getAttribute("data-over") === null, scrollTo(top: number) { log.scrollTop = top; flushSync(onScroll); } };
  };
  test("at the bottom it lies over a message: not drawn, and a new message does not bring it up", () => {
    const r = room({ messages: range(8) });
    const p = parts(r);
    expect(p.log.scrollTop).toBe(400);
    p.scrollTo(400);
    expect(p.drawn()).toBe(false);
    r.draw({ messages: range(9) });
    p.scrollTo(500);
    expect(p.drawn()).toBe(false);
  });
  test("he scrolls: drawn, and gone 1.2 s after the last move", async () => {
    const p = parts(room({ messages: range(8) }));
    p.scrollTo(150);
    expect(p.drawn()).toBe(true);
    await Bun.sleep(700);
    p.scrollTo(140);
    await Bun.sleep(700);
    expect(p.drawn()).toBe(true);
    await Bun.sleep(700);
    expect(p.drawn()).toBe(false);
  });
  test("in its own place, over no message, it stays", async () => {
    const p = parts(room({ messages: range(8) }));
    p.scrollTo(0);
    await Bun.sleep(1_300);
    expect(p.drawn()).toBe(true);
  });
});

test("one observer on the box; it and a look still to come end with the conversation", async () => {
  const r = room({ unread: true });
  await r.wait();
  expect(Sight.all.map((s) => [s.options.threshold, s.gone])).toEqual([[[0, 0.25, 0.5, 0.75, 1], false]]);
  await r.moveTo(720);
  place.top = IN_SIGHT;
  Sight.all[0]!.check();
  flushSync(() => root!.unmount());
  root = null;
  await r.wait();
  expect(r.seen).toEqual([5]);
  expect(Sight.all.map((s) => s.gone)).toEqual([true]);
});

test("a browser without IntersectionObserver: a new message and scrolling still count", async () => {
  const had = globalThis.IntersectionObserver;
  (globalThis as Record<string, unknown>).IntersectionObserver = undefined;
  try {
    const r = room({ unread: true });
    await r.wait();
    r.draw({ messages: range(6) });
    await r.wait();
    expect(r.seen).toEqual([5, 6]);
  } finally { globalThis.IntersectionObserver = had; }
});

test("only what a phone's keyboard covers is lifted, not what the page keeps below the window", () => {
  const all = { height: 800, offsetTop: 0, scale: 1 };
  const keyboard = { height: 500, offsetTop: 0, scale: 1 };
  expect(coveredBelow(700, 800, all)).toBe(0);
  expect(coveredBelow(1180, 800, all)).toBe(0); // the card is half under the fold: no keyboard
  expect(coveredBelow(800, 800, keyboard)).toBe(300);
  expect(coveredBelow(1180, 800, keyboard)).toBe(300);
  expect(coveredBelow(800, 800, { ...keyboard, offsetTop: 100 })).toBe(200); // the phone moved the page up itself
  expect(coveredBelow(450, 800, keyboard)).toBe(0);
  expect(coveredBelow(800, 800, { ...keyboard, scale: 1.6 })).toBe(0); // zoomed in
});
