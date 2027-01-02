import { afterEach, describe, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { SinceView } from "../src/since/since.types.ts";
import type { CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { NowBody, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { awayWords, SEEN_AFTER_MS, SinceBody, SinceLines, sinceMeta, useSinceCard } from "../src/web/components/workspace.dock.since.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { clashLine, slowLine } from "../src/web/lib/workspace.now.hints.ts";

const MIN = 60_000;
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
const NOW = at(23, 8);
const view = (over: Partial<SinceView> = {}): SinceView => ({
  span: { from: at(22, 22, 10), to: at(23, 7, 45) }, finished: { count: 2, items: [{ taskId: 7, title: "Menu", project: "app" }, { taskId: 8, title: "Logo", project: "shop" }] },
  stuck: { count: 1, items: [{ taskId: 9, title: "Deploy", project: "app" }] }, newNeeds: 3, cost: { usd: 4.2, about: true, items: [{ project: "app", usd: 4.2 }] }, ...over,
});
const lines = (v: SinceView) => renderToStaticMarkup(createElement(SinceLines, { view: v, now: NOW, onOpen: () => {} }));

describe("Since you left", () => {
  test("three lines that open to links; what waits is only counted", () => {
    const out = lines(view());
    expect(out.match(/<details/g)).toHaveLength(3);
    expect(out).toContain("Yesterday 22:10 to 07:45 · 3 new in Needs you</p>");
    expect(out).toContain(">2 finished</span>");
    expect(out).toContain("Menu, Logo");
    expect(out).toMatch(/href="[^"]*task=T-7[^"]*"/);
    expect(out).toContain(">About $4.20 spent</span>");
    expect(out).toContain('href="#/analytics"');
  });
  test("a line with nothing to say is not there", () => {
    const out = lines(view({ stuck: { count: 0, items: [] }, newNeeds: 0, cost: null }));
    expect(out.match(/<details/g)).toHaveLength(1);
    expect(out).not.toMatch(/stuck|Needs you|\$/);
    expect(sinceMeta(view())).toBe("2 finished · 1 stuck or failed");
  });
  test("the day is said only when it is another one", () => {
    expect([awayWords({ from: at(23, 6), to: at(23, 7) }, NOW), awayWords({ from: at(18, 18), to: at(23, 7) }, NOW)]).toEqual(["06:00 to 07:00", "Fri 18 Dec 18:00 to 07:00"]);
  });
  test("a saved order from before the card gets it right after Needs you, wherever he put that", () => {
    // The video card stands above them all: it is there only while a video is open.
    expect(orderCards(["now", "work"]).slice(0, 9)).toEqual(["video", "needs", "since", "connection", "machine", "now", "terminal", "requests", "work"]);
    expect(orderCards(["now", "needs", "work"]).slice(0, 9)).toEqual(["video", "now", "terminal", "needs", "since", "connection", "machine", "requests", "work"]);
    expect(orderCards(["needs", "now", "work"]).slice(0, 9)).toEqual(["video", "needs", "since", "connection", "machine", "now", "terminal", "requests", "work"]);
    expect(orderCards(["now", "since", "needs"]).slice(0, 7)).toEqual(["video", "now", "terminal", "since", "connection", "machine", "needs"]);
  });
});

/** Draws into the tiny page with a hand-driven IntersectionObserver, and holds back the seen timer. */
function page() {
  const restore = installTinyDom();
  const g = globalThis as unknown as Record<string, unknown>;
  const old = { setTimeout: globalThis.setTimeout, fetch: globalThis.fetch, io: g.IntersectionObserver };
  const signs = new Map<string, () => void>();
  const seenTimers: (() => void)[] = [];
  let intersect = (_: boolean) => {};
  g.addEventListener = (name: string, fn: () => void) => void signs.set(name, fn);
  g.IntersectionObserver = class {
    constructor(cb: (es: { isIntersecting: boolean }[]) => void) { intersect = (on) => cb([{ isIntersecting: on }]); }
    observe() {}
    disconnect() {}
  };
  g.setTimeout = (fn: () => void, ms?: number) => (ms === SEEN_AFTER_MS ? seenTimers.push(fn) : old.setTimeout(fn, ms));
  const root = createRoot(tinyBox());
  return {
    seenTimers,
    draw: async (node: ReactNode) => { flushSync(() => root.render(node)); await Bun.sleep(20); },
    touch: () => signs.get("pointermove")?.(),
    intersect: (on: boolean) => intersect(on),
    async close() {
      flushSync(() => root.unmount());
      await Bun.sleep(20);
      Object.assign(g, { setTimeout: old.setTimeout, fetch: old.fetch, IntersectionObserver: old.io });
      restore();
    },
  };
}

describe("an absence that was seen", () => {
  let open: ReturnType<typeof page> | undefined;
  afterEach(async () => { await open?.close(); open = undefined; });
  const body = (v: SinceView, onSeen: () => void) => createElement(SinceBody, { view: v, onSeen, onDone: () => {} });

  test("the seen timer runs only while the body is really on screen", async () => {
    const p = (open = page());
    let pings = 0;
    await p.draw(body(view(), () => { pings++; }));
    p.touch();
    p.intersect(false); // a closed card: its body is not rendered
    expect(p.seenTimers).toHaveLength(0);
    p.intersect(true);
    expect(p.seenTimers).toHaveLength(1);
    p.seenTimers[0]!();
    expect(pings).toBe(1);
  });

  test("a seen one is read again: its label, no Got it, no ping", async () => {
    const p = (open = page());
    let pings = 0;
    await p.draw(body(view({ seen: true, newNeeds: 0 }), () => { pings++; }));
    p.touch();
    p.intersect(true);
    p.seenTimers.forEach((fn) => fn());
    expect(pings).toBe(0);
    const out = renderToStaticMarkup(body(view({ seen: true, newNeeds: 0 }), () => {}));
    expect(out).toContain("Last time you were away");
    expect(out).toContain(">2 finished</span>");
    expect(out).not.toContain("Got it");
    expect(renderToStaticMarkup(body(view(), () => {}))).toContain("Got it");
  });

  const cardOf = async (v: SinceView | null) => {
    const p = (open = page());
    globalThis.fetch = (async () => Response.json({ view: v })) as unknown as typeof fetch;
    let card!: CardView;
    const Probe = () => { card = useSinceCard(true, false); return card.body; };
    await p.draw(createElement(Probe));
    return card;
  };

  test("the card of a seen one is no news: no count, and the closed line says when and what", async () => {
    const card = await cardOf(view({ seen: true, newNeeds: 0 }));
    expect(card.facts.content).toBe(false);
    expect(card.count).toBeUndefined();
    expect(card.meta).toStartWith("Last: ");
    expect(card.meta).toEndWith("22:10 to 07:45 · 2 finished · 1 stuck or failed");
  });

  test("never an absence with news: the card says when it fills in, in both languages", async () => {
    let card = await cardOf(null);
    expect(card.meta).toBe("Nothing yet");
    expect(renderToStaticMarkup(card.body as never)).toContain("When you are away for 30 minutes or more, this shows what finished, what got stuck and what it cost.");
    await open!.close();
    setCurrentLang("id");
    try {
      card = await cardOf(null);
      expect(card.meta).toBe("Belum ada");
      expect(renderToStaticMarkup(card.body as never)).toContain("Saat Anda pergi 30 menit atau lebih, di sini muncul apa yang selesai, apa yang macet, dan biayanya.");
    } finally {
      setCurrentLang("en");
    }
  });
});

describe("the hints of Working now", () => {
  const bots = [{ taskId: "a", name: "coder", nickname: "Cody", step: "Editing files", since: new Date(NOW).toISOString() }, { taskId: "b", name: "reviewer", nickname: "Remy", step: "Editing files", since: new Date(NOW).toISOString() }];
  const slow = { taskId: "b", role: "architect", forMs: 41 * MIN, usualMs: 12 * MIN };
  test("who is on one file, in words; only helpers on screen count", () => {
    expect(clashLine([{ file: "src/a.ts", taskIds: ["a", "b"] }], bots)).toBe("Cody and Remy are both changing src/a.ts");
    expect(clashLine([{ file: "src/a.ts", taskIds: ["a", "b"] }, { file: "src/b.ts", taskIds: ["a", "b"] }], bots)).toBe("Cody and Remy are both changing src/a.ts and 1 more file");
    expect(clashLine([{ file: "x", taskIds: ["a", "b"] }], [bots[0]!, { ...bots[1]!, nickname: "Cody" }])).toBe("2 helpers are changing x");
    expect(clashLine([{ file: "src/a.ts", taskIds: ["a", "gone"] }], bots)).toBeNull();
    expect(slowLine(slow)).toBe("41m so far; an architect usually takes 12m");
  });
  test("both stand in the card, and nothing without hints", () => {
    const run: RunData = { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true } as Speaker, live: true, mood: "waiting", label: "Waiting", bots, shells: [], shellInfos: [] };
    const out = renderToStaticMarkup(createElement(NowBody, { run: { ...run, hints: { clashes: [{ file: "src/a.ts", taskIds: ["a", "b"] }], slow: [slow] } } }));
    expect(out).toContain("Cody and Remy are both changing src/a.ts");
    expect(out.match(/usually takes/g)).toHaveLength(1);
    expect(renderToStaticMarkup(createElement(NowBody, { run }))).not.toMatch(/changing|usually/);
  });
});
