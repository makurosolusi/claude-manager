import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as customize from "../src/web/components/workspace.dock.customize.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { DOCK_KEPT_KEY } from "../src/web/lib/workspace.dock.order.ts";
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
afterEach(() => { g.localStorage = before; });

/** The column with its Customize panel open, both fed by the same render. */
function column(data: DockData, kept: readonly string[] = []) {
  const store = new Map([[DOCK_KEPT_KEY, kept.join(",")]]);
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: noop, removeItem: noop };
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
  test("all empty", () => {
    const c = column(quiet);
    expect([c.shown, c.drawn]).toEqual([0, 0]);
    expect(c.empty).toBeGreaterThan(0);
    expect(rows(c.out, "empty now")).toBe(c.empty);
    expect(c.off).toBe(1); // Learning, until he turns it on
  });
  test("some", () => {
    const c = column(busy);
    expect([c.shown, c.drawn]).toEqual([1, 1]);
    expect(rows(c.out, "shown")).toBe(1);
  });
  test("all", () => {
    const kept = DOCK_CARD_IDS.filter((id) => id !== "files" && id !== "learning");
    const c = column(quiet, kept);
    expect(c.drawn).toBe(kept.length);
    expect([c.shown, c.empty]).toEqual([c.drawn, 0]);
    expect(rows(c.out, "always shown")).toBe(c.drawn);
  });
  test("the chat's line is marked as no widget, and the explanation is one sentence", () => {
    const c = column(quiet);
    expect(c.out).toMatch(/\/>This chat<span[^>]*>line above</);
    expect(c.out).toContain(">Empty ones hide, unless you turned them on or moved them.</p>");
  });
  test("a card that waits to join is shown soon, not empty; one still being read says nothing", () => {
    expect(widgetState(false, true, false)).toBe("soon");
    expect(widgetState(false, false, true)).toBeUndefined();
    expect(widgetState(false, false, false)).toBe("empty");
    expect(widgetState(true, false, false)).toBe("shown");
  });
});
