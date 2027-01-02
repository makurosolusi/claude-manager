import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { CustomizePanel, OverviewHeader, type CustomizeProps } from "../src/web/components/workspace.dock.customize.tsx";
import { DOCK_HIDDEN_KEY, DOCK_KEPT_KEY, DOCK_ORDER_KEY, parseHidden, placedIn, readHidden, readKept, setShown, writeHidden, writeKept } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES, DOCK_ITEM_IDS } from "../src/web/lib/workspace.layout.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const data: DockData = {
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: null, onOpenBoard: () => {},
};
const dock = (docked = true) => renderToStaticMarkup(createElement(ChatDock, { docked, ...data }));
const noop = () => {};
const panel = (over: Partial<CustomizeProps> = {}) => renderToStaticMarkup(createElement(CustomizePanel, {
  id: "p", widgets: ["session", "now", "browser", "work"], hidden: [], onShow: noop, onMove: noop, onReset: noop, changed: false, onClose: noop, ...over,
}));

const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
beforeAll(() => LazyDockCards.preload());
afterEach(() => { store.clear(); g.localStorage = real; });

describe("hidden widgets state", () => {
  test("every registered widget has a title", () => {
    for (const id of DOCK_ITEM_IDS) expect(DOCK_CARD_TITLES[id]).toBeTruthy();
  });
  test("parseHidden keeps known, unique ids in registry order", () => {
    expect(parseHidden(["now", "nope", "work", "now", ""])).toEqual(["work", "now"]);
    expect(parseHidden([])).toEqual([]);
  });
  test("setShown hides and shows again without duplicates", () => {
    const h = setShown(setShown([], "session", false), "work", false);
    expect(h).toEqual(["session", "work"]);
    expect(setShown(h, "session", false)).toEqual(["session", "work"]);
    expect(setShown(h, "session", true)).toEqual(["work"]);
  });
  test("write then read round-trips; none hidden removes the key; blocked storage shows every widget", () => {
    g.localStorage = fake;
    writeHidden(["now", "work"]);
    expect(store.get(DOCK_HIDDEN_KEY)).toBe("now,work");
    expect(readHidden()).toEqual(["work", "now"]);
    writeHidden(["learning"]);
    expect(readHidden()).toEqual(["learning"]);
    writeHidden([]);
    expect(store.has(DOCK_HIDDEN_KEY)).toBe(false);
    g.localStorage = { getItem: () => { throw new Error("blocked"); } };
    expect(readHidden()).toEqual([]);
  });
  test("a card he turned on or moved is kept, also when the new list is empty; an older order says which one he moved", () => {
    g.localStorage = fake;
    expect(readKept()).toEqual([]);
    expect(placedIn("jobs,work,reminders,nextup,running,browser,team,session,files,notes,learning,threads,telegram,contacts".split(","))).toEqual(["coming"]);
    store.set(DOCK_ORDER_KEY, "files,work,reminders,nextup");
    expect(readKept()).toEqual(["files"]);
    writeKept([]); // Reset: nothing is guessed from the older order any more
    expect(readKept()).toEqual([]);
    writeKept(["notes"]);
    expect(readKept()).toEqual(["notes"]);
  });
});

describe("Overview", () => {
  test("the docked column is labelled Overview, with its title and a collapsed Customize widgets button", () => {
    const out = dock();
    expect(out).toContain('<aside id="chat-dock" aria-label="Overview"');
    expect(out).toContain(">Overview</h2>");
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*>.*Customize widgets<\/span><\/button>/);
    expect(out).not.toContain("Reset order");
  });
  test("the drawer's own title says Overview, so its row has only Customize widgets; both places call it Overview", async () => {
    expect(dock(false)).toContain("Customize widgets");
    expect(dock(false)).not.toContain(">Overview</h2>");
    const page = await Bun.file(new URL("../src/web/components/workspace.active.tsx", import.meta.url)).text();
    expect(page).toContain('overview: "Overview"');
    expect(page).toContain("title={SAY().overview}");
    expect(page).not.toContain("Team and status");
  });
  test("a hidden widget is not rendered; the kept ones follow the saved order", () => {
    g.localStorage = fake;
    store.set(DOCK_HIDDEN_KEY, "session,files");
    store.set(DOCK_ORDER_KEY, "notes,now");
    store.set(DOCK_KEPT_KEY, "now,notes,files");
    const out = dock();
    expect(out).not.toContain('id="dock-session"');
    expect(out).not.toContain('id="dock-files"');
    expect(out.indexOf('id="dock-notes"')).toBeGreaterThan(-1);
    expect(out.indexOf('id="dock-notes"')).toBeLessThan(out.indexOf('id="dock-now"'));
  });
  test("with every widget hidden it says how to get them back", () => {
    g.localStorage = fake;
    store.set(DOCK_HIDDEN_KEY, DOCK_CARD_IDS.join(","));
    const out = dock();
    for (const id of DOCK_CARD_IDS) expect(out).not.toContain(`id="dock-${id}"`);
    expect(out).toContain("All widgets are hidden. Use Customize widgets to show them again.");
  });
  test("the header alone renders closed", () => {
    const out = renderToStaticMarkup(createElement(OverviewHeader, { widgets: ["now"], hidden: [],onShow: noop, onMove: noop, onReset: noop, changed: false }));
    expect(out).not.toContain("Reset to default");
    expect(out).not.toMatch(/\d new</);
  });
  test("new cards that wait are said in the title row, where they move nothing", () => {
    expect(renderToStaticMarkup(createElement(OverviewHeader, { news: 2, widgets: ["now"], hidden: [],onShow: noop, onMove: noop, onReset: noop, changed: false }))).toContain(">2 new</button>");
  });
});

describe("Customize widgets panel", () => {
  test("lists each widget with a Show checkbox; a hidden one is unchecked so it can come back", () => {
    const out = panel({ hidden: ["session"] });
    expect(out).toContain('aria-label="Customize widgets"');
    expect(out.match(/type="checkbox"/g)?.length).toBe(4);
    expect(out).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Working now/);
    expect(panel({ states: { browser: "empty" } })).toMatch(/\/>Browser<span[^>]*><svg[^>]*lucide-inbox.*?<\/svg>empty now</);
    expect(out).not.toContain("Move This chat");
    expect(out).toMatch(/<input type="checkbox"[^>]*\/>This chat/);
    expect(out).not.toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>This chat/);
  });
  test("Up is disabled on the first widget and Down on the last, each with a spoken name", () => {
    const out = panel();
    expect(out).toMatch(/aria-label="Move Working now up" disabled=""/);
    expect(out).not.toMatch(/aria-label="Move Working now down" disabled=""/);
    expect(out).toMatch(/aria-label="Move Tasks down" disabled=""/);
  });
  test("Reset to default is disabled until something changed; touch targets grow on narrow screens", () => {
    expect(panel()).toMatch(/<button type="button" disabled=""[^>]*>Reset to default/);
    expect(panel({ changed: true })).not.toMatch(/disabled=""[^>]*>Reset to default/);
    expect(panel()).toContain("max-sm:size-11");
    expect(panel()).toContain("max-sm:min-h-11");
  });
});
