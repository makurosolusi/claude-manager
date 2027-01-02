import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as customize from "../src/web/components/workspace.dock.customize.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { widgetState } from "../src/web/lib/workspace.dock.rule.ts";
import { DOCK_CARD_IDS } from "../src/web/lib/workspace.layout.ts";

// Customize widgets says of each ticked entry what it does now, from the same facts the column draws (T-1091). test-only fixtures
const noop = () => {};
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const run = { speaker, live: false, mood: "done" as const, label: "Done", bots: [], shells: [], shellInfos: [] };
const quiet: DockData = { run, session: { usedPct: 38, costUsd: 0.42 }, board: null, onOpenBoard: noop };
const busy: DockData = { ...quiet, board: { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], card: null, debt: [], steps: [{ id: "T-1", text: "Pay", state: "review" }] } };

const g = globalThis as { localStorage?: unknown };
const before = g.localStorage;
beforeAll(() => LazyDockCards.preload());
afterEach(() => { g.localStorage = before; });

/** The column with its Customize panel open, both fed by the same render. */
function column(data: DockData) {
  g.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
  const header = spyOn(customize, "OverviewHeader").mockImplementation((p) => createElement(customize.CustomizePanel, { ...p, id: "c", onClose: noop }));
  try {
    const out = renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data }));
    const line = /data-widgets="">([^<]*)</.exec(out)?.[1] ?? "";
    const said = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);
    return { out, line, shown: said("shown"), empty: said("empty now"), off: said("off"), drawn: DOCK_CARD_IDS.filter((id) => out.includes(`id="dock-${id}"`)).length };
  } finally { header.mockRestore(); }
}
const rows = (out: string, word: string) => out.split(`>${word}</span>`).length - 1;

describe("the line on top of Customize widgets equals the cards drawn", () => {
  test("all empty: each stays as a line", () => {
    const c = column(quiet);
    expect([c.shown, c.off]).toEqual([0, 0]);
    expect(c.drawn).toBe(DOCK_CARD_IDS.length - 4); // no Video while none is open, no Results without a chat's files, no Connection without a chat, and Needs you has its own calm line
    expect(c.empty).toBeGreaterThan(0);
    expect(rows(c.out, "empty now")).toBe(c.empty);
  });
  test("some", () => {
    const c = column(busy);
    expect(c.shown).toBe(1);
    expect(rows(c.out, "shown")).toBe(1);
  });
  test("the chat's line is marked as no widget, and the explanation is one sentence", () => {
    const c = column(quiet);
    expect(c.out).toMatch(/\/>This chat<span[^>]*>line above</);
    expect(c.out).toContain(">Quiet ones become small tiles.</p>");
  });
  test("a card that waits to join is shown soon, not empty; one still being read says nothing", () => {
    expect(widgetState(false, true, false)).toBe("soon");
    expect(widgetState(false, false, true)).toBeUndefined();
    expect(widgetState(false, false, false)).toBe("empty");
    expect(widgetState(true, false, false)).toBe("shown");
  });
});
