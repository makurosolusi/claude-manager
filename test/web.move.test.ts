// Calm chat motion (T-1526): what glides, what stays instant, and that nothing is left behind.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StreamCaret } from "../src/web/components/manager.chat.text.tsx";
import { createMover, flyFrom, setOrigin, STREAM_CARET, takeOrigin } from "../src/web/lib/move.ts";
import { firstShown } from "../src/web/lib/stick.bottom.ts";

const saved = { style: globalThis.getComputedStyle, media: globalThis.matchMedia, document: globalThis.document };
let tokens = "200ms";
let reduced = false;
Object.assign(globalThis, {
  document: { documentElement: {} },
  getComputedStyle: () => ({ getPropertyValue: (n: string) => (n.startsWith("--motion") ? tokens : "") }),
  matchMedia: () => ({ matches: reduced }),
});
afterAll(() => Object.assign(globalThis, { getComputedStyle: saved.style, matchMedia: saved.media, document: saved.document }));
beforeEach(() => { tokens = "200ms"; reduced = false; });

interface Anim { frames: any[]; cancelled: boolean; progress: number }
function world() {
  const list = { style: { overflowY: "" } };
  const box = { clientHeight: 400, clientWidth: 300, scrollTop: 0, offsetTop: 0, getBoundingClientRect: () => ({ top: 0 }) };
  const anims: Record<string, Anim[]> = {};
  const row = (name: string, top: number, height = 100, over: { move?: string; streamed?: boolean } = {}) => ({
    id: name, offsetTop: top, offsetHeight: height, parentElement: list,
    getAttribute: () => over.move ?? null,
    querySelector: () => (over.streamed ? {} : null),
    animate(frames: any[]) {
      const a: Anim = { frames, cancelled: false, progress: 0 };
      (anims[name] ??= []).push(a);
      return { cancel: () => { a.cancelled = true; }, effect: { getComputedTiming: () => ({ progress: a.progress }) } };
    },
  });
  const mover = createMover(() => box as unknown as HTMLElement);
  const rows = (...r: ReturnType<typeof row>[]) => r as unknown as HTMLElement[];
  const count = () => Object.values(anims).flat().length;
  return { list, box, anims, row, mover, rows, count };
}
const from = (a: Anim) => a.frames[0].transform as string;

describe("gliding", () => {
  test("rows that moved glide from where they were, and the list is clipped meanwhile", () => {
    const w = world();
    const a = w.row("a", 100), b = w.row("b", 200);
    w.mover.read(w.rows(a, b));
    a.offsetTop = 40; b.offsetTop = 140;
    w.mover.settle(w.rows(a, b), { quiet: false });
    expect(from(w.anims.a![0]!)).toBe("translateY(60px)");
    expect(w.list.style.overflowY).toBe("clip");
    w.mover.stop();
    expect(w.anims.a![0]!.cancelled).toBe(true);
    expect(w.list.style.overflowY).toBe("");
  });
  test("a small move and a move taller than the box stay instant", () => {
    const w = world();
    const a = w.row("a", 100), b = w.row("b", 900);
    w.mover.read(w.rows(a, b));
    a.offsetTop = 72; b.offsetTop = 400;
    w.mover.settle(w.rows(a, b), { quiet: false });
    expect(w.count()).toBe(0);
    expect(w.list.style.overflowY).toBe("");
  });
  test("an interrupted glide goes on from where the row is", () => {
    const w = world();
    const a = w.row("a", 300);
    w.mover.read(w.rows(a));
    a.offsetTop = 200;
    w.mover.settle(w.rows(a), { quiet: false });
    w.anims.a![0]!.progress = 0.6;
    w.mover.settle(w.rows(a), { quiet: false }); // nothing moved: left alone
    expect(w.anims.a!.length).toBe(1);
    a.offsetTop = 150;
    w.mover.settle(w.rows(a), { quiet: false });
    expect(w.anims.a![0]!.cancelled).toBe(true);
    expect(from(w.anims.a![1]!)).toBe("translateY(90px)");
    w.mover.stop();
  });
  test("the clip comes off by itself once the glide is over", async () => {
    tokens = "0.01s";
    const w = world();
    const a = w.row("a", 300);
    w.mover.read(w.rows(a));
    a.offsetTop = 200;
    w.mover.settle(w.rows(a), { quiet: false });
    expect(w.list.style.overflowY).toBe("clip");
    await Bun.sleep(90);
    expect(w.list.style.overflowY).toBe("");
  });
  test("a row replaced under the same data-move keeps its identity: it glides and does not fade", () => {
    const w = world();
    const a = w.row("a", 100), streamed = w.row("s", 200, 100, { move: "m1", streamed: true });
    w.mover.read(w.rows(a, streamed));
    const done = w.row("done", 140, 100, { move: "m1" });
    w.mover.settle(w.rows(a, done), { quiet: false });
    expect(w.anims.done!.map(from)).toEqual(["translateY(60px)"]);
    w.mover.stop();
  });
});

describe("new rows", () => {
  test("fade in after a known row; streamed text does not", () => {
    const w = world();
    const a = w.row("a", 100);
    w.mover.read(w.rows(a));
    w.mover.settle(w.rows(a, w.row("b", 200), w.row("s", 300, 20, { streamed: true })), { quiet: false });
    expect(w.anims.b![0]!.frames[0]).toEqual({ opacity: 0, transform: "translateY(8px)" });
    expect(w.anims.s).toBeUndefined();
    w.mover.stop();
  });
  test("earlier history, a page taller than the box, a first draw and a quiet settle only record", () => {
    const w = world();
    const more = w.row("more", 0, 20), a = w.row("a", 20);
    w.mover.settle(w.rows(more, a), { quiet: false });
    a.offsetTop = 120;
    w.mover.settle(w.rows(more, w.row("old", 20), a), { quiet: false });
    w.anims.a!.length = 0;
    w.mover.settle(w.rows(more, a, w.row("huge", 220, 500)), { quiet: false });
    w.mover.settle(w.rows(more, a, w.row("q", 220)), { quiet: true });
    expect(w.anims.old).toBeUndefined();
    expect(w.anims.huge).toBeUndefined();
    expect(w.anims.q).toBeUndefined();
    w.mover.stop();
  });
  const grow = (by: number, streamed: boolean) => {
    const w = world();
    const a = w.row("a", 200), b = w.row("b", 300, 100, { streamed });
    w.mover.read(w.rows(a, b));
    a.offsetTop -= by; b.offsetTop -= by; b.offsetHeight += by;
    w.mover.settle(w.rows(a, b), { quiet: false });
    return w;
  };
  test("text being written that grows by a few lines is followed instantly", () => {
    expect(grow(60, true).count()).toBe(0);
    expect(grow(84, true).count()).toBe(0);
  });
  test("a block that arrives in a row glides, beside text being written too", () => {
    for (const w of [grow(60, false), grow(150, true)]) {
      expect(w.anims.a).toHaveLength(1);
      expect(w.anims.b).toHaveLength(1);
    }
    expect(from(grow(150, true).anims.a![0]!)).toBe("translateY(150px)");
  });
  test("nothing above the view is measured", () => {
    const w = world();
    w.box.scrollTop = 1000;
    let read = 0;
    const far = w.row("far", 0);
    Object.defineProperty(far, "offsetTop", { get: () => (read++, 0) });
    w.mover.read(w.rows(far, w.row("near", 800), w.row("here", 1100)));
    expect(read).toBe(0);
  });
});

test("reduced motion and 0 ms tokens: no animation at all", () => {
  for (const off of [() => { reduced = true; }, () => { tokens = "0ms"; }]) {
    reduced = false; tokens = "200ms"; off();
    const w = world();
    const a = w.row("a", 300);
    w.mover.read(w.rows(a));
    a.offsetTop = 200;
    w.mover.settle(w.rows(a, w.row("b", 300)), { quiet: false });
    flyFrom(a as unknown as HTMLElement, { left: 0, top: 0, width: 10 } as DOMRect);
    expect(w.count()).toBe(0);
    expect(w.list.style.overflowY).toBe("");
  }
});

test("a hero flies from its origin, which is taken once and expires", () => {
  const frames: any[] = [];
  const el = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 200 }), animate: (f: any[]) => frames.push(...f) };
  setOrigin("sent", { left: 10, top: 250, width: 100 } as DOMRect);
  flyFrom(el as unknown as HTMLElement, takeOrigin("sent"), { scale: true });
  expect(frames[0].transform).toBe("translate(-90px, 200px) scale(0.5)");
  expect(takeOrigin("sent")).toBeNull();
  const now = Date.now;
  setOrigin("sent", {} as DOMRect);
  Date.now = () => now() + 1500;
  try { expect(takeOrigin("sent")).toBeNull(); } finally { Date.now = now; }
});

test("the caret the mover looks for is the one streamed text draws", () => {
  const markup = renderToStaticMarkup(createElement(StreamCaret));
  expect(markup).toStartWith("<span");
  expect(markup).toContain(STREAM_CARET.replace("span.", "").replace("\\", ""));
});

test("firstShown: the first named row in view", () => {
  const rows = [["", 0], ["a", 20], ["b", 120], ["c", 220]].map(([id, offsetTop]) => ({ id: id as string, offsetTop: offsetTop as number, offsetHeight: offsetTop ? 100 : 20 }));
  expect(firstShown(rows, 0, 0)?.id).toBe("a");
  expect(firstShown(rows, 130, 0)?.id).toBe("b");
  expect(firstShown(rows, 900, 0)).toBeNull();
});

describe("in the chat", () => {
  const scene = async (name: string) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "stick.answer.probe.ts"), name], { stdout: "pipe", stderr: "inherit" });
    return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!) as { top: number; atBottom: boolean; moves: string[] };
  };
  test("at the end: the view is set on the new end and the rows glide up to it", async () => {
    expect(await scene("glide")).toMatchObject({ top: 700, atBottom: true, moves: ["a translateY(100px)", "b translateY(100px)", "c translateY(8px)"] });
  });
  test("scrolled up: neither the view nor a row moves", async () => {
    expect(await scene("away")).toMatchObject({ top: 100, atBottom: false, moves: [] });
  });
  test("at the very top, history that lands above keeps the row he reads", async () => {
    expect(await scene("atTop")).toMatchObject({ top: 300, moves: [] });
  });
});
