// T-1526: the journey card and its rows move only on a change he can watch, never on the first paint or with reduced motion.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Journey } from "../src/board/journey.types.ts";
import { Appear } from "../src/web/components/workspace.journey.presence.tsx";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

interface Anim { el: string; frames: Keyframe[]; cancelled: boolean; onfinish?: () => void; cancel: () => void }
const anims: Anim[] = [];
let reduced = false;
let restore = () => {};
const g = globalThis as any;
let realStyle: unknown;

beforeAll(() => {
  restore = installTinyDom();
  realStyle = g.getComputedStyle;
  g.getComputedStyle = () => ({ getPropertyValue: (n: string) => (n === "--motion-enter" ? "200ms" : "") });
  g.matchMedia = () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} });
  g.HTMLElement.prototype.animate = function (this: { tagName: string }, frames: Keyframe[]) {
    const a: Anim = { el: this.tagName, frames, cancelled: false, cancel: () => { a.cancelled = true; } };
    anims.push(a);
    return a;
  };
});
afterAll(async () => {
  await Bun.sleep(20); // React's own scheduled work still reads `window`
  delete g.HTMLElement.prototype.animate;
  g.getComputedStyle = realStyle;
  restore();
});
beforeEach(() => { anims.length = 0; reduced = false; });

const page = () => {
  const box = tinyBox();
  const root = createRoot(box);
  return { box, draw: (node: ReactNode) => flushSync(() => root.render(node)), html: () => markupOf(box), done: () => flushSync(() => root.unmount()) };
};
const appear = (text: string | null, ready?: boolean) => createElement(Appear, { ready, children: text && createElement("p", null, text) });
/** Ends the fades; the redraw they ask for is flushed. */
const finish = () => flushSync(() => anims.forEach((a) => a.onfinish?.()));

describe("something above the chat", () => {
  test("there at the first paint: at once", () => {
    const p = page();
    p.draw(appear("card"));
    p.draw(appear("card"));
    expect(p.html()).toContain("card");
    expect(anims).toHaveLength(0);
    p.done();
  });
  test("there when its data is first read: at once; a later one comes in from above, once", () => {
    const p = page();
    p.draw(appear(null, false));
    p.draw(appear("card", true));
    expect(anims).toHaveLength(0);
    p.draw(appear(null, true));
    finish();
    anims.length = 0;
    p.draw(appear("card", true));
    for (let i = 0; i < 5; i++) p.draw(appear("card", true));
    expect(anims.map((a) => a.frames[0])).toEqual([{ opacity: 0, transform: "translateY(-8px)" }]);
    p.done();
  });
  test("leaving: it fades where it stands and is removed when the fade ends; coming back cancels the fade", () => {
    const p = page();
    p.draw(appear("card"));
    p.draw(appear(null));
    expect(p.html()).toContain("card");
    expect(anims.map((a) => a.frames)).toEqual([[{ opacity: 1 }, { opacity: 0 }]]);
    p.draw(appear("card"));
    expect(anims[0]!.cancelled).toBe(true);
    expect(anims).toHaveLength(1);
    p.draw(appear(null));
    finish();
    expect(p.html()).toBe("");
    p.done();
  });
  test("reduced motion: no animation, gone at once", () => {
    reduced = true;
    const p = page();
    p.draw(appear(null));
    p.draw(appear("card"));
    p.draw(appear(null));
    expect(anims).toHaveLength(0);
    expect(p.html()).toBe("");
    p.done();
  });
});

describe("rows of the journey card", () => {
  const journey = (requestId: number): Journey => ({
    requestId, title: `Request ${requestId}`, asked: "", askedAt: 0, state: "working",
    steps: [{ title: "Build", state: "now" }], done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: 100 - requestId,
  });
  const card = (...ids: number[]) => createElement(JourneyCard, { journeys: ids.map(journey), hidePaths: false });
  test("a row that joins comes in, one that leaves fades and then goes; the others stay still", () => {
    const p = page();
    p.draw(card(1, 2));
    expect(anims).toHaveLength(0);
    p.draw(card(1, 2, 3));
    expect(anims.map((a) => [a.el, a.frames[0]])).toEqual([["LI", { opacity: 0, transform: "translateY(-8px)" }]]);
    anims.length = 0;
    p.draw(card(1, 3));
    expect(p.html()).toContain("Request 2");
    expect(anims.map((a) => [a.el, a.frames[1]])).toEqual([["LI", { opacity: 0 }]]);
    finish();
    expect(p.html()).not.toContain("Request 2");
    p.done();
  });
});
