import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { ChatMenu, EditableTitle } from "../src/web/components/workspace.header.tsx";
import { UserBubble } from "../src/web/components/workspace.message.tsx";
import { CHAT_COLUMN, DOCK_CARDS_KEY, DOCK_KEY, DOCK_MIN_AREA, dockFits, dockVisible, readCollapsed, readDockPref, watchWidth, writeCollapsed, writeDockPref } from "../src/web/lib/workspace.layout.ts";

// test-only fixtures
const board: Board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps: [], debt: [], card: null };
const html = (props: Partial<Parameters<typeof WorkBoard>[0]> = {}) => renderToStaticMarkup(createElement(WorkBoard, { board, loading: false, error: null, onClose: () => {}, ...props }));

const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
afterEach(() => { store.clear(); g.localStorage = real; });

describe("dock threshold", () => {
  test("docks from 1040 px of chat area, not below", () => {
    expect(DOCK_MIN_AREA).toBe(1040);
    expect(dockFits(1039)).toBe(false);
    expect(dockFits(1040)).toBe(true);
    expect(dockFits(390)).toBe(false);
    expect(dockFits(1460)).toBe(true);
  });
  test("what shows: docked follows the saved choice, the drawer its own", () => {
    expect(dockVisible(true, true, false)).toBe(true);
    expect(dockVisible(true, false, true)).toBe(false);
    expect(dockVisible(false, true, false)).toBe(false);
    expect(dockVisible(false, false, true)).toBe(true);
  });
});

describe("remembered dock choice", () => {
  test("defaults to open when nothing, junk or blocked storage is there", () => {
    g.localStorage = fake;
    expect(readDockPref()).toBe(true);
    store.set(DOCK_KEY, "banana");
    expect(readDockPref()).toBe(true);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readDockPref()).toBe(true);
    expect(() => writeDockPref(false)).not.toThrow();
  });
  test("closed is saved and read back, open again clears it", () => {
    g.localStorage = fake;
    writeDockPref(false);
    expect(store.get(DOCK_KEY)).toBe("closed");
    expect(readDockPref()).toBe(false);
    writeDockPref(true);
    expect(readDockPref()).toBe(true);
  });
});

describe("measuring the layout element", () => {
  // test-only: a ResizeObserver stand-in that records its callback, and an element whose width we move
  const watched: { cb: () => void; disconnected: boolean }[] = [];
  class FakeObserver { rec = { cb: () => {}, disconnected: false }; constructor(cb: () => void) { this.rec.cb = cb; watched.push(this.rec); } observe() {} disconnect() { this.rec.disconnected = true; } }
  const Fake = FakeObserver as unknown as typeof ResizeObserver;

  test("reads the width at once, again on every resize, and stops on cleanup", () => {
    watched.length = 0;
    const el = { clientWidth: 1700 };
    const seen: number[] = [];
    const stop = watchWidth(el, (px) => seen.push(px), Fake);
    expect(seen).toEqual([1700]);
    el.clientWidth = 900;
    watched[0]!.cb();
    expect(seen).toEqual([1700, 900]);
    stop();
    expect(watched[0]!.disconnected).toBe(true);
  });
  test("without ResizeObserver it still reads once", () => {
    const seen: number[] = [];
    watchWidth({ clientWidth: 1500 }, (px) => seen.push(px), undefined)();
    expect(seen).toEqual([1500]);
  });
  test("a wide chat area with nothing saved docks open; a saved close stays closed; narrow is the overlay", () => {
    g.localStorage = fake;
    const shows = (area: number, overlay = false) => dockVisible(dockFits(area), readDockPref(), overlay);
    expect(shows(1700)).toBe(true);
    expect(shows(1100)).toBe(true);
    expect(shows(700)).toBe(false);
    expect(shows(700, true)).toBe(true);
    writeDockPref(false);
    expect(shows(1700)).toBe(false);
  });
});

describe("work board placement", () => {
  test("the board is always the fixed overlay with a Close button", () => {
    const over = html();
    expect(over).toContain("fixed");
    expect(over).toContain('aria-label="Close"');
    expect(over).toContain('id="work-board"');
    expect(over).not.toContain("w-[360px]");
  });
});

describe("remembered collapsed cards", () => {
  test("none, junk or blocked storage means all open; unknown ids are dropped", () => {
    g.localStorage = fake;
    expect(readCollapsed()).toEqual([]);
    store.set(DOCK_CARDS_KEY, "banana,,work");
    expect(readCollapsed()).toEqual(["work"]);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readCollapsed()).toEqual([]);
    expect(() => writeCollapsed(["team"])).not.toThrow();
  });
  test("saved cards are read back in card order", () => {
    g.localStorage = fake;
    writeCollapsed(["session", "team"]);
    expect(store.get(DOCK_CARDS_KEY)).toBe("session,team");
    expect(readCollapsed()).toEqual(["team", "session"]);
  });
});

describe("column and top bar", () => {
  test("the chat column keeps the 760 reading width", () => {
    expect(CHAT_COLUMN).toContain("max-w-[760px]");
    expect(CHAT_COLUMN).not.toContain("1120");
    expect(renderToStaticMarkup(createElement(UserBubble, null, "hi"))).not.toContain("880");
  });
  test("the title truncates and carries its full name in a tooltip, renamable or not", () => {
    const t = "A very long chat title that would run under the avatars";
    for (const onRename of [undefined, () => {}]) {
      const out = renderToStaticMarkup(createElement(EditableTitle, { title: t, onRename, editing: false, setEditing: () => {} }));
      expect(out).toContain("truncate");
      expect(out).toContain('role="tooltip"');
      expect(out.split(t).length).toBeGreaterThan(2);
    }
  });
  test("More menu holds the Files item for narrow widths (md:hidden) and a spot for the Work board item", () => {
    const out = renderToStaticMarkup(createElement(ChatMenu, { files: { open: false, toggle: () => {} } }));
    expect(out).toContain("Show files");
    expect(out).toContain("md:hidden");
    expect(out).toContain('id="workspace-header-menu"');
    expect(renderToStaticMarkup(createElement(ChatMenu, {}))).not.toContain("Show files");
  });
});
