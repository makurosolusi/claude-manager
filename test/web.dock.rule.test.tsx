import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import * as order from "../src/web/lib/workspace.dock.order.ts";
import * as layout from "../src/web/lib/workspace.layout.ts";

// T-1053 (IMPROVE/02-widget.md): the Overview shows a card only when it has something to say, and what the owner stored keeps its
// meaning. Uses only modules that existed before, so each test can be seen failing on the older code by its assertion.

beforeAll(() => LazyDockCards.preload());

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const board = (steps: Step[] = []): Board => ({ managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps, debt: [], card: null });
const data = (over: Partial<DockData> = {}): DockData => ({
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 }, board: board(), onOpenBoard: () => {}, ...over,
});
const dock = (over: Partial<DockData> = {}, docked = true) => renderToStaticMarkup(createElement(ChatDock, { docked, ...data(over) }));
/** The ids of the cards on screen, top to bottom. */
const cards = (html: string) => [...html.matchAll(/<details id="dock-([a-z]+)"/g)].map((m) => m[1]!).filter((id) => id !== "session");
const store = new Map<string, string>();
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
const seeded = (entries: Record<string, string>) => {
  for (const [k, v] of Object.entries(entries)) store.set(k, v);
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
};
afterEach(() => { store.clear(); g.localStorage = real; });
const OLD = "work,reminders,nextup,running,browser,team,session,files,notes,jobs,learning,threads,telegram,contacts".split(",");
const ids = (list: readonly string[]) => list.join(",");

describe("the rule: a card with nothing to say is one closed tile, none ever vanishes", () => {
  /** The ids of the cards that are open. */
  const open = (html: string) => cards([...html.matchAll(/<details id="dock-[a-z]+" open=""/g)].map((m) => m[0]).join(""));
  // Needs you at zero is told by the headline, Results needs a chat's files, Video an open video, Connection a chat.
  // Machine is a watched block that has not answered here.
  const LINES = layout.DOCK_CARD_IDS.filter((id) => id !== "video" && id !== "needs" && id !== "files" && id !== "connection");
  test("nothing going on: every card as a tile", () => {
    expect(cards(dock())).toEqual(LINES);
    expect(open(dock())).toEqual([]);
  });
  test("a task waits: only Tasks is open", () => {
    const out = dock({ board: board([{ id: "T-1", text: "Pay", state: "review" }]) });
    expect(open(out)).toEqual(["work"]);
    expect(cards(out)).toEqual(["work", ...LINES.filter((id) => id !== "work")]); // blocks first, then tiles
  });
  test("tiles start closed; the ones he opened are open again, a collapsed block stays collapsed", () => {
    seeded({ [layout.DOCK_OPEN_KEY]: "people", [layout.DOCK_CARDS_KEY]: "work" });
    expect(open(dock({ board: board([{ id: "T-1", text: "Pay", state: "review" }]) }))).toEqual(["people"]);
  });
  test("this chat is one line in the head, never a card with three rows of nothing", () => {
    const out = dock({ session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42, today: { usd: 3.1, at: Date.now() } } });
    const [head, details] = out.split("</summary>").map((html) => html.replace(/<[^>]*>/g, ""));
    expect(head).toContain("Opus 4.7 · 62% memory left · this chat $0.42 · today $3.10"); // today: what all chats cost
    expect(details).toContain("Cost so far (est.)$0.42"); // this chat's own total
    expect(dock({ session: { usedPct: null, costUsd: 0 } })).not.toContain("not reported yet");
  });
});

describe("what the owner stored keeps its meaning", () => {
  test("a merged card stands where the first of its parts stood", () => {
    expect(ids(order.orderCards(["contacts", "work", "jobs", "running", "reminders", "threads", "team"])).startsWith("video,needs,since,connection,machine,people,requests,work,coming,now,")).toBe(true);
    seeded({ [order.DOCK_ORDER_KEY]: ids(["team", ...OLD.filter((x) => x !== "team")]) });
    expect(ids(order.readOrder())).toBe("video,needs,since,connection,machine,now,terminal,requests,work,coming,browser,files,notes,learning,people,telegram");
  });
  test("what waits on him is on top of an order that does not know it, and stays where he puts it", () => {
    expect(order.orderCards(["people", "nextup"]).slice(0, 2)).toEqual(["video", "needs"]); // Next up is gone: its place says nothing
    expect(ids(order.orderCards(["work", "needs", "people"])).startsWith("video,requests,work,needs,since,connection,machine,people,")).toBe(true);
  });
  test("a merged card is hidden only when all its parts were hidden", () => {
    seeded({ [order.DOCK_HIDDEN_KEY]: "running,reminders,jobs,contacts,session" });
    expect(ids(order.readHidden())).toBe("session,coming");
  });
  test("and collapsed only when all its parts were collapsed", () => {
    seeded({ [layout.DOCK_CARDS_KEY]: "threads,contacts,running,work" });
    expect(ids(layout.readCollapsed())).toBe("work,people");
  });
  test("This chat hidden: the line in the head stays away too", () => {
    seeded({ [order.DOCK_HIDDEN_KEY]: "session" });
    expect(dock()).not.toContain("Opus 4.7");
  });
  test("a card he placed himself keeps its place", () => {
    seeded({ [order.DOCK_ORDER_KEY]: ids(["telegram", ...OLD.filter((x) => x !== "telegram")]) });
    expect(cards(dock()).slice(1, 3)).toEqual(["machine", "telegram"]); // Machine is new to his order: under Since you left
  });
  test("Next up is gone, also where it was turned on; Learning is there unless he hid it", () => {
    seeded({ [order.DOCK_OPTIN_KEY]: "nextup" });
    expect(cards(dock())).not.toContain("nextup");
    expect(cards(dock())).toContain("learning");
    seeded({ [order.DOCK_HIDDEN_KEY]: "learning" });
    expect(cards(dock())).not.toContain("learning");
  });
});
