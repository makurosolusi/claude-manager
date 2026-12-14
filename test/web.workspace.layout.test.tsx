import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { ChatMenu, EditableTitle } from "../src/web/components/workspace.header.tsx";
import { UserBubble } from "../src/web/components/workspace.message.tsx";
import { boardVisible, CHAT_COLUMN, DOCK_KEY, DOCK_MIN_AREA, dockFits, PROSE_MAX, readDockPref, writeDockPref } from "../src/web/lib/workspace.layout.ts";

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
  test("what shows: docked follows the saved choice, the overlay its own", () => {
    expect(boardVisible(true, true, false)).toBe(true);
    expect(boardVisible(true, false, true)).toBe(false);
    expect(boardVisible(false, true, false)).toBe(false);
    expect(boardVisible(false, false, true)).toBe(true);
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

describe("work board placement", () => {
  test("the overlay is fixed and says Close; docked is a static column that says Hide Work board", () => {
    const over = html();
    expect(over).toContain("fixed");
    expect(over).toContain('aria-label="Close"');
    const dock = html({ docked: true });
    expect(dock).not.toContain("fixed");
    expect(dock).toContain("w-[360px]");
    expect(dock).toContain('aria-label="Hide Work board"');
    expect(dock).toContain('id="work-board"');
  });
});

describe("column and top bar", () => {
  test("column is fluid to 1120, prose is capped at 880", () => {
    expect(CHAT_COLUMN).toContain("max-w-[1120px]");
    expect(PROSE_MAX).toBe("max-w-[880px]");
    expect(renderToStaticMarkup(createElement(UserBubble, null, "hi"))).toContain(PROSE_MAX);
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
