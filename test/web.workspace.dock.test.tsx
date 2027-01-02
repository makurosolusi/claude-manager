import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import type { Journey } from "../src/board/journey.types.ts";
import { DOCK_CARDS_KEY } from "../src/web/lib/workspace.layout.ts";
import { DOCK_HIDDEN_KEY, DOCK_ORDER_KEY, moveCard, orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { resetRequests, takePage } from "../src/web/lib/requests.store.ts";
import { spans, weightOf } from "../src/web/lib/workspace.dock.rule.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const board = (steps: Step[] = [], debt: Board["debt"] = []): Board => ({ managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps, debt, card: null });
const data = (over: Partial<DockData> = {}): DockData => ({
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: board(), onOpenBoard: () => {}, ...over,
});
const dock = (docked: boolean, over: Partial<DockData> = {}) => renderToStaticMarkup(createElement(ChatDock, { docked, ...data(over) }));

const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
beforeAll(() => LazyDockCards.preload());
afterEach(() => { store.clear(); g.localStorage = real; });

describe("the dock", () => {
  /** Work and Working now have something to say. */
  const busy: Partial<DockData> = { board: board([{ id: "T-1", text: "Pay", state: "review" }]), run: { speaker, live: true, mood: "planning", label: "Planning…", bots: [], shells: [], shellInfos: [] } };
  test("docked it is the 340 px aside#chat-dock with every block open", () => {
    const out = dock(true, busy);
    expect(out).toContain('<aside id="chat-dock"');
    expect(out).toContain("width:340px");
    for (const id of ["now", "work"]) expect(out).toMatch(new RegExp(`<details id="dock-${id}" open=""`));
  });
  test("in the drawer it is a plain div with the same id, never an aside", () => {
    const out = dock(false);
    expect(out).toContain('<div id="chat-dock"');
    expect(out).not.toContain("<aside");
  });
  test("collapsed cards are read back from storage", () => {
    g.localStorage = fake;
    store.set(DOCK_CARDS_KEY, "work");
    const out = dock(true, busy);
    expect(out).toMatch(/<details id="dock-now" open=""/);
    expect(out).toMatch(/<details id="dock-work" class/);
  });
});

describe("blocks and tiles", () => {
  test("news makes a block; a still or quiet card is a tile, and the video is a block while open", () => {
    expect(weightOf("work", { content: true })).toBe("block");
    expect(weightOf("work", { content: false })).toBe("tile");
    expect(weightOf("requests", { content: true, still: true })).toBe("tile");
    expect(weightOf("video", { content: true, still: true })).toBe("block");
    expect(weightOf("notes", { content: true })).toBe("tile");
  });
  test("a tile left alone in its row takes the whole row", () => {
    const tiles = (wide: string) => [...spans((["coming", "people", "browser"] as const).map((id) => ({ id, wide: id === wide })))];
    expect(tiles("")).toEqual(["browser"]);
    expect(tiles("people")).toEqual(["coming", "people", "browser"]);
  });
});

describe("My requests and Tasks, two cards", () => {
  const journey = { requestId: 1, title: "Make the login page work for every one of the team", state: "working", done: 3, total: 6 } as Journey;
  const planned = board([{ id: "T-2", text: "Pay", state: "review" }]);
  planned.journeys = [journey];
  /** The markup of one widget, its header controls included. */
  const widget = (out: string, id: string) => out.split("data-widget=").find((part) => part.startsWith(`"${id}"`)) ?? "";
  const at = (out: string, id: string) => out.indexOf(`data-widget="${id}"`);

  test("each has its own title and menu, Tasks its own count, My requests above", () => {
    const out = dock(true, { board: planned });
    const quiet = dock(true); //both tiles: a card with something to say stands above the tiles
    expect(at(quiet, "requests")).toBeGreaterThan(-1);
    expect(at(quiet, "requests")).toBeLessThan(at(quiet, "work"));
    for (const [id, title] of [["requests", "My requests"], ["work", "Tasks"]] as const) {
      expect(widget(out, id)).toContain(`>${title}</span>`);
      expect(widget(out, id)).toContain(`aria-label="Actions for ${title}"`);
    }
    expect(widget(out, "work")).toContain(", 1 unfinished task");
    expect(widget(out, "requests")).not.toContain(", 1 unfinished task");
    expect(out).not.toContain("My work");
    expect(out).not.toContain('role="tablist"');
  });
  test("the progress line is on My requests only, under the name its row has", () => {
    const out = dock(true, { board: planned });
    expect(widget(out, "requests")).toContain('role="progressbar"');
    expect(widget(out, "requests")).toContain("3 of 6");
    expect(widget(out, "work")).not.toContain('role="progressbar"');
    takePage("/p/dock", { days: [], next: null, openEarlier: [{ key: "T:1", id: 1, title: journey.title, label: "Login page", state: "working", askedAt: 1, updatedAt: 1, closedAt: null, done: 3, total: 6, waiting: 0 } as never] });
    try {
      expect(widget(dock(true, { board: planned, root: "/p/dock" }), "requests")).toContain('aria-label="Progress of Login page"');
    } finally {
      resetRequests();
    }
  });
  test("a saved order wins as it is; one without requests gets it directly above Tasks", () => {
    expect(orderCards(["work", "now", "requests"]).filter((id) => ["work", "now", "requests"].includes(id))).toEqual(["work", "now", "requests"]);
    const added = orderCards(["now", "work", "coming"]);
    expect(added.indexOf("requests")).toBe(added.indexOf("work") - 1);
  });
  test("moving one leaves the other where it is", () => {
    expect(moveCard(["requests", "work", "now"], "work", { after: "now" })).toEqual(["requests", "now", "work"]);
    g.localStorage = fake;
    store.set(DOCK_ORDER_KEY, "work,now,requests");
    const out = dock(true, { board: planned });
    expect(at(out, "work")).toBeLessThan(at(out, "now"));
    expect(at(out, "now")).toBeLessThan(at(out, "requests"));
  });
  test("hiding one leaves the other", () => {
    g.localStorage = fake;
    for (const [hidden, left] of [["work", "requests"], ["requests", "work"]] as const) {
      store.set(DOCK_HIDDEN_KEY, hidden);
      const out = dock(true, { board: planned });
      expect([at(out, hidden), at(out, left) > -1]).toEqual([-1, true]);
    }
  });
});

describe("status line", () => {
  const props = { speaker, live: true, mood: "waiting" as const, label: "waiting on 4 bots" };
  const team = { workers: [], pool: [], entries: [], onOpenChanges: () => {} };
  test("with a team it is a section with the manager's line and no bare chevron button", () => {
    const out = renderToStaticMarkup(createElement(ActivityStrip, { ...props, team }));
    expect(out).toContain("<section");
    expect(out).toContain("Max");
    expect(out).toContain("waiting on 4 bots");
    expect(out).not.toContain("aria-controls");
  });
  test("an ended turn shows its summary", () => {
    const out = renderToStaticMarkup(createElement(ActivityStrip, { ...props, live: false, summary: "3 bots · 4m · $0.38", outcome: "done", team }));
    expect(out).toContain("3 bots · 4m · $0.38");
    expect(out).not.toContain("View changes");
  });
  test("an idle team with nothing to say renders nothing", () => {
    expect(renderToStaticMarkup(createElement(ActivityStrip, { ...props, live: false, team }))).toBe("");
  });
  test("without a team (the terminal view) it stays a plain section", () => {
    const out = renderToStaticMarkup(createElement(ActivityStrip, props));
    expect(out).toContain("<section");
    expect(out).not.toContain("aria-controls");
  });
});
