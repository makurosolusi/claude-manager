import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { CustomizePanel } from "../src/web/components/workspace.dock.customize.tsx";
import { DOCK_HIDDEN_KEY, DOCK_ORDER_KEY, DOCK_OPTIN_KEY, moveCard, orderCards, readHidden, writeHidden } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const data: DockData = {
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: null, onOpenBoard: () => {},
};
const dock = () => renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data }));
const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
afterEach(() => { store.clear(); g.localStorage = real; });

describe("Next up widget", () => {
  test("it is hidden by default", () => {
    g.localStorage = fake;
    expect(readHidden()).toEqual(["nextup", "learning"]);
    expect(dock()).not.toContain('id="dock-nextup"');
  });
  test("an old saved layout without it still hides it", () => {
    g.localStorage = fake;
    store.set(DOCK_ORDER_KEY, "work,running,session");
    store.set(DOCK_HIDDEN_KEY, "session");
    expect(readHidden()).toEqual(["session", "nextup", "learning"]); // registry order
    expect(dock()).not.toContain('id="dock-nextup"');
  });
  test("turning it on is remembered; with nothing to say it is one closed line with a drag handle", () => {
    g.localStorage = fake;
    writeHidden(["learning"]);
    expect(store.get(DOCK_OPTIN_KEY)).toBe("nextup");
    expect(readHidden()).toEqual(["learning"]);
    const out = dock();
    expect(out).toMatch(/<details id="dock-nextup" class/); // closed
    expect(out).toContain(">Nothing needs you<");
    expect(out).toContain("Move Next up widget. Drag");
    expect(out).not.toContain('id="dock-next"');
  });
  test("Customize widgets lists it with an unchecked box while hidden", () => {
    const out = renderToStaticMarkup(createElement(CustomizePanel, {
      id: "p", widgets: ["work", "nextup"], hidden: ["nextup"], kept: [], onShow: () => {}, onMove: () => {}, onReset: () => {}, changed: false, onClose: () => {},
    }));
    expect(out).toContain("Next up");
    expect(out).toMatch(/<input type="checkbox"[^>]*\/>Next up/);
    expect(out).not.toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Next up/);
  });
  test("it is in the registry with a title and can be reordered", () => {
    expect(DOCK_CARD_TITLES.nextup).toBe("Next up");
    const moved = moveCard([...DOCK_CARD_IDS], "nextup", -1);
    expect(moved.indexOf("nextup")).toBe(DOCK_CARD_IDS.indexOf("nextup") - 1);
    expect(orderCards(["people", "nextup"]).slice(0, 2)).toEqual(["people", "nextup"]);
    expect(orderCards(["work"])).toContain("nextup"); // an old order that lacks it still lists it
  });
});
