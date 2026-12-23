import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import * as order from "../src/web/lib/workspace.dock.order.ts";
import * as layout from "../src/web/lib/workspace.layout.ts";

// T-1053 (IMPROVE/02-widget.md): the Overview shows a card only when it has something to say, and what the owner stored keeps its
// meaning. Uses only modules that existed before, so each test can be seen failing on the older code by its assertion.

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

describe("the rule: a card shows only when it has something to say", () => {
  test("nothing going on: no card at all, not eleven empty ones", () => {
    expect(cards(dock())).toEqual([]);
  });
  test("a task waits: only Work", () => {
    expect(cards(dock({ board: board([{ id: "T-1", text: "Pay", state: "review" }]) }))).toEqual(["work"]);
  });
  test("this chat is one line in the head, never a card with three rows of nothing", () => {
    const out = dock({ session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42, today: { usd: 3.1, at: Date.now() } } });
    const [head, details] = out.split("</summary>").map((html) => html.replace(/<[^>]*>/g, ""));
    expect(head).toContain("Opus 4.7 · 62% memory left · today $3.10"); // what all chats cost today
    expect(head).not.toContain("$0.42");
    expect(details).toContain("Cost so far (est.)$0.42"); // this chat's own total
    expect(dock({ session: { usedPct: null, costUsd: 0 } })).not.toContain("not reported yet");
  });
});

describe("what the owner stored keeps its meaning", () => {
  test("a merged card stands where the first of its parts stood", () => {
    expect(ids(order.orderCards(["contacts", "work", "jobs", "running", "reminders", "threads", "team"])).startsWith("needs,since,people,work,coming,now,")).toBe(true);
    seeded({ [order.DOCK_ORDER_KEY]: ids(["team", ...OLD.filter((x) => x !== "team")]) });
    expect(ids(order.readOrder())).toBe("needs,since,now,work,coming,browser,files,notes,learning,people,telegram");
  });
  test("what waits on him is on top of an order that does not know it, and stays where he puts it", () => {
    expect(order.orderCards(["people", "nextup"])[0]).toBe("needs"); // Next up is gone: its place says nothing
    expect(ids(order.orderCards(["work", "needs", "people"])).startsWith("work,needs,since,people,")).toBe(true);
  });
  test("a merged card is hidden only when all its parts were hidden", () => {
    seeded({ [order.DOCK_HIDDEN_KEY]: "running,reminders,jobs,contacts,session" });
    expect(ids(order.readHidden())).toBe("session,coming,learning");
  });
  test("and collapsed only when all its parts were collapsed", () => {
    seeded({ [layout.DOCK_CARDS_KEY]: "threads,contacts,running,work" });
    expect(ids(layout.readCollapsed())).toBe("work,people");
  });
  test("This chat hidden: the line in the head stays away too", () => {
    seeded({ [order.DOCK_HIDDEN_KEY]: "session" });
    expect(dock()).not.toContain("Opus 4.7");
  });
  test("a card he placed himself stays, as one closed line; the ones he never touched go", () => {
    seeded({ [order.DOCK_ORDER_KEY]: ids(["telegram", ...OLD.filter((x) => x !== "telegram")]) });
    const out = dock();
    expect(cards(out)).toEqual(["telegram"]);
    expect(out).not.toContain('<details id="dock-telegram" open');
  });
  test("Next up turned on leaves no empty card behind; Learning stays only for an owner who moved it", () => {
    seeded({ [order.DOCK_OPTIN_KEY]: "nextup" });
    expect(cards(dock())).toEqual([]);
    expect(ids(order.readHidden())).toBe("learning");
    seeded({ [order.DOCK_ORDER_KEY]: ids(["learning", ...OLD.filter((x) => x !== "learning")]) });
    expect(order.readHidden()).not.toContain("learning" as never);
  });
});
