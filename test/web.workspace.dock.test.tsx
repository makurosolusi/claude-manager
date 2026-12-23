import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { NextUpView, nextUpMeta } from "../src/web/components/workspace.dock.next.tsx";
import type { NextItem } from "../src/web/lib/overview.suggest.ts";
import type { Reminder } from "../src/web/lib/reminders.client.ts";
import { DOCK_CARDS_KEY } from "../src/web/lib/workspace.layout.ts";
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
afterEach(() => { store.clear(); g.localStorage = real; });

describe("the dock", () => {
  /** Work and Working now have something to say. */
  const busy: Partial<DockData> = { board: board([{ id: "T-1", text: "Pay", state: "review" }]), run: { speaker, live: true, mood: "planning", label: "Planning…", bots: [], shells: [], shellInfos: [] } };
  test("docked it is the 280 px aside#chat-dock with every card open", () => {
    const out = dock(true, busy);
    expect(out).toContain('<aside id="chat-dock"');
    expect(out).toContain("width:280px");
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

describe("Next up", () => {
  const item = (n: number, over: Partial<NextItem> = {}): NextItem => ({ key: `k${n}`, tone: "warning", text: `Thing ${n}`, actions: [{ label: "Open", act: { kind: "open", href: `#/x/${n}` } }], ...over });
  const view = (items: NextItem[]) => renderToStaticMarkup(createElement(NextUpView, { items, busy: null, onAct: () => {}, onDismiss: () => {} }));
  test("the dock shows no Next up card by default; with nothing pending the body says so", () => {
    expect(dock(true)).not.toContain('id="dock-nextup"');
    expect(view([])).toContain("Nothing needs you right now.");
  });
  test("its body lists what needs the owner and the card meta counts it", () => {
    const out = view([item(1)]);
    expect(nextUpMeta(1)).toBe("1 needs you");
    expect(nextUpMeta(2)).toBe("2 need you");
    expect(out).toContain('href="#/x/1"');
    expect(out).toContain('aria-label="Dismiss: Thing 1"');
  });
  test("shows the 3 most urgent, then Show more with the rest", () => {
    const out = view([1, 2, 3, 4, 5].map((n) => item(n)));
    for (const n of [1, 2, 3]) expect(out).toContain(`Thing ${n}`);
    expect(out).not.toContain("Thing 4");
    expect(out).toContain("Show more (2 left)");
  });
  test("write actions are buttons and every target is 44 px on a phone", () => {
    const r = { id: "r1", text: "Call", due: "2026-12-19T09:00:00Z" } as Reminder;
    const out = view([item(1, { actions: [{ label: "Done", act: { kind: "done", reminder: r } }, { label: "Snooze 1h", act: { kind: "snooze", reminder: r } }] })]);
    expect(out).toMatch(/<button[^>]*>Done<\/button>/);
    expect(out).toMatch(/<button[^>]*>Snooze 1h<\/button>/);
    expect(out.match(/max-sm:min-h-11/g)?.length).toBeGreaterThanOrEqual(2); // the two actions (the card's own summary is the shared DockCard's)
    expect(out).toContain("max-sm:size-11");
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
