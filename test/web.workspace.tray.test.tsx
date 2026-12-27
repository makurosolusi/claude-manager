import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatMenuItems } from "../src/web/components/workspace.chat.menu.tsx";
import { ChatTray } from "../src/web/components/workspace.tray.tsx";
import { sidebarKey } from "../src/web/lib/workspace.sidebar.keys.ts";
import { addEntry, badgeOf, machineLabel, readTray, removeEntry, splitTray, trayItems, trayKey, TRAY_KEY, TRAY_MAX, writeTray, type TrayEntry, type TrayItem } from "../src/web/lib/workspace.tray.ts";

// T-1146: Minimize chat (⌥M) and the row of minimized chats are back.

const g = globalThis as unknown as { localStorage?: unknown };
const saved = g.localStorage;
afterEach(() => { g.localStorage = saved; });
const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  return m;
};
const noop = () => {};

// test-only fixtures
const NOW = Date.parse("2026-12-17T10:00:00Z");
const mgr = (id: string, over: object = {}) => ({ id, status: "waiting", exit: null, cwd: "/Users/me/acme/web", name: `Chat ${id}`, createdAt: "2026-12-17T08:00:00Z", lastEventAt: "2026-12-17T09:50:00Z", workers: 0, ...over }) as never;
const state = (state: string, reason: string) => ({ board: { state: { state, reason, since: null, workers: 0, asks: 0 } } });
const entry = (id: string, at = "2026-12-17T09:00:00Z"): TrayEntry => ({ id, root: "/Users/me/acme/web", at });
const item = (id: string, over: Partial<TrayItem> = {}): TrayItem => ({ id, root: "/r", title: `Chat ${id}`, where: "this computer · web", status: "idle", unread: false, line: "Idle · 10m ago", ...over });

describe("a minimized chat reads its live state", () => {
  test("working, needs you and idle, each with where it runs and its last activity", () => {
    const items = trayItems([entry("a"), entry("b"), entry("c")], [mgr("a", state("working", "turn")), mgr("b", state("waiting", "question")), mgr("c")], NOW, "this computer");
    expect(items.map((i) => [i.status, i.line])).toEqual([["working", "Working · 10m ago"], ["needs", "Waiting for you · 10m ago"], ["idle", "Idle · 10m ago"]]);
    expect(items[0]).toMatchObject({ title: "Chat a", where: "this computer · web" });
  });
  test("it is new when it moved after it was put away; one that is gone or on screen never shows", () => {
    expect(badgeOf(trayItems([entry("c")], [mgr("c")], NOW, "m")[0]!)).toBe("New");
    expect(badgeOf(trayItems([entry("c", "2026-12-17T09:55:00Z")], [mgr("c")], NOW, "m")[0]!)).toBeNull();
    expect(trayItems([entry("a"), entry("gone"), entry("open")], [mgr("a"), mgr("open")], NOW, "m", "open").map((i) => i.id)).toEqual(["a"]);
    expect([machineLabel("localhost"), machineLabel("mac-mini.lan")]).toEqual(["this computer", "mac-mini.lan"]);
  });
});

describe("the row is remembered in this browser", () => {
  test("newest first, a chat once, capped, and there after a reload", () => {
    const m = store();
    const list = ["a", "b", "c", "a"].reduce<TrayEntry[]>((l, id) => addEntry(l, entry(id)), []);
    writeTray(list);
    expect(m.has(TRAY_KEY)).toBe(true);
    expect(readTray().map((e) => e.id)).toEqual(["a", "c", "b"]);
    expect(removeEntry(readTray(), "c").map((e) => e.id)).toEqual(["a", "b"]);
    expect(Array.from({ length: TRAY_MAX + 5 }, (_, n) => entry(`m${n}`)).reduce<TrayEntry[]>(addEntry, [])).toHaveLength(TRAY_MAX);
  });
  test("junk or blocked storage is an empty row", () => {
    store({ [TRAY_KEY]: "{not json" });
    expect(readTray()).toEqual([]);
    store({ [TRAY_KEY]: JSON.stringify([{ id: 1 }, entry("ok")]) });
    expect(readTray().map((e) => e.id)).toEqual(["ok"]);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readTray()).toEqual([]);
    expect(() => writeTray([entry("a")])).not.toThrow();
  });
});

describe("the row", () => {
  const html = (items: TrayItem[], over: Partial<Parameters<typeof ChatTray>[0]> = {}) => renderToStaticMarkup(createElement(ChatTray, { items, onRestore: noop, onClose: noop, ...over }));
  test("absent when empty; an item can be restored, or closed while the manager keeps working", () => {
    expect(html([])).toBe("");
    const out = html([item("a", { status: "needs", line: "Waiting for you · 10m ago" })]);
    expect(out).toContain('aria-label="Minimized chats"');
    expect(out).toContain('data-badge="needs"');
    expect(out).toContain('aria-label="Restore Chat a, Waiting for you · 10m ago, this computer · web"');
    expect(out).toContain('aria-label="Close view: the manager keeps working"');
  });
  test("each item shows its state as a picture: waiting a bell, idle a still cup, unread a check", () => {
    const mark = (over: Partial<TrayItem>) => html([item("a", over)]).match(/data-status="[a-z]+"[^>]*><span[^>]*>/)?.[0] ?? "";
    expect(mark({ status: "needs" })).toContain('data-act="you"');
    expect(mark({ status: "working" })).toContain('data-act="think"');
    expect(mark({ status: "working" })).not.toContain("data-still");
    expect(mark({ status: "idle" })).toContain('data-act="idle"');
    expect(mark({ status: "idle" })).toContain("data-still");
    expect(mark({ status: "idle", unread: true })).toContain('data-act="done"');
  });
  test("the newest three side by side, the rest behind +N, which says when one there needs him", () => {
    const items = ["a", "b", "c", "d"].map((id) => item(id));
    expect(splitTray(items).more.map((i) => i.id)).toEqual(["d"]);
    const out = html([...items, item("e", { status: "needs" })]);
    expect(out.match(/data-tray-item=/g)).toHaveLength(3);
    expect(out).toContain('aria-label="2 more minimized chats, 1 need you"');
  });
  test("on a phone one 44 px handle; its list is out of the tab order until opened", () => {
    const out = html([item("a", { status: "needs" }), item("b")], { phone: true });
    expect(out).toContain("2 minimized chats · 1 need you");
    expect(out).toContain("inert");
    expect(out).toMatch(/aria-expanded="false"[^>]*class="[^"]*min-h-11/);
  });
});

describe("Minimize chat", () => {
  const e = (over: object = {}) => ({ code: "KeyM", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false, ...over });
  test("⌥M, with no other key and never while he types; no sidebar shortcut has it", () => {
    expect(trayKey(e(), false)).toBe(true);
    expect(trayKey(e(), true)).toBe(false);
    for (const over of [{ altKey: false }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { code: "Escape" }]) expect(trayKey(e(over), false)).toBe(false);
    for (const inSidebar of [true, false]) expect(sidebarKey({ key: "µ", ...e() }, { editable: false, inSidebar })).toBeNull();
  });
  test("it is an entry of the chat's menu, with its shortcut, only where there is a chat to put away", () => {
    const menu = (chat: object) => renderToStaticMarkup(createElement(ChatMenuItems, { chat }));
    expect(menu({ onMinimize: noop })).toMatch(/data-more="minimize"[\s\S]*Minimize chat[\s\S]*⌥M/);
    expect(menu({ onRename: noop })).not.toContain("Minimize");
  });
});
