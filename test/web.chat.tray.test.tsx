import { afterEach, describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatTray } from "../src/web/components/chat.tray.tsx";
import { CLOSE_LABEL, TrayItemView } from "../src/web/components/chat.tray.item.tsx";
import { IconButton } from "../src/web/components/ui/icon.button.tsx";
import {
  addEntry, badgeOf, machineLabel, readTray, removeEntry, splitTray, trayItems, trayKey, TRAY_KEY, TRAY_MAX, TRAY_VISIBLE, writeTray,
  type TrayEntry, type TrayItem,
} from "../src/web/lib/chat.tray.ts";
import { sidebarKey } from "../src/web/lib/workspace.sidebar.keys.ts";
import { DOCK_KEY, readCollapsed, readDockPref, writeCollapsed, writeDockPref } from "../src/web/lib/workspace.layout.ts";
import { readCompact, saveCompact } from "../src/web/lib/workspace.chats.rail.ts";

const g = globalThis as unknown as { localStorage?: unknown; fetch?: unknown };
const saved = { localStorage: g.localStorage, fetch: g.fetch };
afterEach(() => { g.localStorage = saved.localStorage; g.fetch = saved.fetch; });
const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  return m;
};
const noop = () => {};

// test-only fixtures
const NOW = Date.parse("2026-12-17T10:00:00Z");
const mgr = (id: string, over: Record<string, unknown> = {}) => ({ id, status: "waiting", cwd: "/Users/me/acme/web", name: `Chat ${id}`, createdAt: "2026-12-17T08:00:00Z", lastEventAt: "2026-12-17T09:50:00Z", workers: 0, ...over }) as never;
const entry = (id: string, at = "2026-12-17T09:00:00Z"): TrayEntry => ({ id, root: "/Users/me/acme/web", at });
const item = (id: string, over: Partial<TrayItem> = {}): TrayItem => ({ id, root: "/r", title: `Chat ${id}`, where: "this computer · acme/web", status: "idle", unread: false, line: "Idle · 10m ago", ...over });

/** Every element in a tree whose props satisfy `by`. */
function find(node: ReactNode, by: (p: Record<string, unknown>) => boolean, out: { props: Record<string, unknown> }[] = []) {
  if (Array.isArray(node)) node.forEach((n) => find(n, by, out));
  else if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    if (by(props)) out.push({ props });
    find(props.children as ReactNode, by, out);
  }
  return out;
}

describe("tray items read the live state", () => {
  test("working, needs you and idle, each with its status word, where and last-activity line", () => {
    const items = trayItems(
      [entry("a"), entry("b"), entry("c"), entry("d")],
      [mgr("a", { status: "working" }), mgr("b", { status: "needs_you" }), mgr("c"), mgr("d", { workers: 2 })],
      NOW, "this computer",
    );
    expect(items.map((i) => i.status)).toEqual(["working", "needs", "idle", "working"]);
    expect(items[0]!.where).toBe("this computer · web"); // the folder name, not its path
    expect(items[0]!.title).toBe("Chat a");
    expect(items[0]!.line).toMatch(/^Working · 10m ago$/);
    expect(items[1]!.line).toStartWith("Needs you · ");
    expect(items[2]!.line).toMatch(/^Idle · 10m ago$/);
  });
  test("a chat is unread when it moved after it was put away; needs-you is its own badge", () => {
    const moved = trayItems([entry("c", "2026-12-17T09:00:00Z")], [mgr("c")], NOW, "m")[0]!;
    expect(moved.unread).toBe(true);
    expect(badgeOf(moved)).toBe("New");
    expect(trayItems([entry("c", "2026-12-17T09:55:00Z")], [mgr("c")], NOW, "m")[0]!.unread).toBe(false);
    expect(badgeOf(trayItems([entry("b")], [mgr("b", { status: "needs_you" })], NOW, "m")[0]!)).toBe("Needs you");
  });
  test("a chat that is gone, and the chat on screen, never show", () => {
    const items = trayItems([entry("a"), entry("gone"), entry("open")], [mgr("a"), mgr("open")], NOW, "m", "open");
    expect(items.map((i) => i.id)).toEqual(["a"]);
  });
  test("a loopback address reads as this computer", () => {
    expect(machineLabel("localhost")).toBe("this computer");
    expect(machineLabel("studio.localhost")).toBe("studio");
    expect(machineLabel("mac-mini.lan")).toBe("mac-mini.lan");
  });
});

describe("the tray is remembered per machine and stacks newest first", () => {
  test("minimize adds at the front, again moves it up, close removes it; all survive a reload (a fresh read of storage)", () => {
    const m = store();
    let list: TrayEntry[] = [];
    for (const id of ["a", "b", "c"]) list = addEntry(list, entry(id));
    list = addEntry(list, entry("a"));
    expect(list.map((e) => e.id)).toEqual(["a", "c", "b"]);
    writeTray(list);
    expect(m.has(TRAY_KEY)).toBe(true);
    expect(readTray().map((e) => e.id)).toEqual(["a", "c", "b"]);
    writeTray(removeEntry(readTray(), "c"));
    expect(readTray().map((e) => e.id)).toEqual(["a", "b"]);
  });
  test("junk or blocked storage is an empty tray; the list is capped", () => {
    store({ [TRAY_KEY]: "{not json" });
    expect(readTray()).toEqual([]);
    store({ [TRAY_KEY]: JSON.stringify([{ id: 1 }, entry("ok")]) });
    expect(readTray().map((e) => e.id)).toEqual(["ok"]);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readTray()).toEqual([]);
    expect(() => writeTray([entry("a")])).not.toThrow();
    let list: TrayEntry[] = [];
    for (let n = 0; n < TRAY_MAX + 5; n++) list = addEntry(list, entry(`m${n}`));
    expect(list).toHaveLength(TRAY_MAX);
    expect(list[0]!.id).toBe(`m${TRAY_MAX + 4}`);
  });
  test("minimize, restore and close never call the host (no stop request), and the tray code imports no host client", async () => {
    g.fetch = () => { throw new Error("the tray must not call the host"); };
    store();
    let list = addEntry([], entry("a"));
    list = removeEntry(list, "a");
    writeTray(list);
    expect(readTray()).toEqual([]);
    for (const f of ["lib/chat.tray.ts", "lib/chat.tray.use.ts", "components/chat.tray.tsx", "components/chat.tray.item.tsx"]) {
      expect(await Bun.file(`${import.meta.dir}/../src/web/${f}`).text()).not.toMatch(/managers\.client|\bstop\(|fetch\(/);
    }
  });
});

describe("the tray strip", () => {
  const html = (items: TrayItem[], over: Partial<Parameters<typeof ChatTray>[0]> = {}) => renderToStaticMarkup(createElement(ChatTray, { items, onRestore: noop, onClose: noop, ...over }));
  test("nothing to show renders nothing", () => expect(html([])).toBe(""));
  test("an item shows name, status dot, badge, machine · project and the last line; X says the manager keeps working", () => {
    const out = html([item("a", { status: "needs", line: "Needs you · Waiting for an answer" })]);
    expect(out).toContain('aria-label="Minimized chats"');
    expect(out).toContain("Chat a");
    expect(out).toContain('data-status="needs"');
    expect(out).toContain("motion-safe:animate-pulse");
    expect(out).toContain('data-badge="needs"');
    expect(out).toContain("this computer · acme/web");
    expect(out).toContain("Needs you · Waiting for an answer");
    expect(out).toContain(`aria-label="${CLOSE_LABEL}"`);
    expect(out).toContain("Close view: the manager keeps working");
    expect(out).toContain('aria-label="Restore Chat a, Needs you, this computer · acme/web"');
    expect(out).toContain("motion-safe:duration-150"); // 150 ms, only for people who allow motion
    expect(out).toContain("focus-ring-inset");
  });
  test("working and idle dots carry no pulse; an unread idle chat gets the New badge", () => {
    const out = html([item("w", { status: "working" }), item("i", { unread: true })]);
    expect(out).toContain('data-status="working"');
    expect(out).toContain('data-badge="new"');
    expect(out.match(/animate-pulse/g)).toBeNull();
  });
  test("the newest three sit side by side and the rest fold into a +N menu", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => item(id));
    expect(splitTray(items).shown.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(TRAY_VISIBLE).toBe(3);
    const out = html(items);
    expect((out.match(/data-tray-item=/g) ?? []).length).toBe(3);
    expect(out).toContain('aria-label="2 more minimized chats"');
    expect(out).toContain(">+2<");
    expect(html(items.slice(0, 3))).not.toContain("more minimized");
  });
  test("a needs-you chat hidden behind +N still shows on the button", () => {
    const out = html([item("a"), item("b"), item("c"), item("d", { status: "needs" })]);
    expect(out).toContain('aria-label="1 more minimized chat, 1 need you"');
  });
  test("restore and close call back with the item; the item is a group with a real button for each", () => {
    const seen: string[] = [];
    const tree = TrayItemView({ item: item("a"), onRestore: () => seen.push("restore"), onClose: () => seen.push("close") });
    const restore = find(tree, (p) => p["data-tray-restore"] === "a")[0]!;
    const close = find(tree, (p) => p.label === CLOSE_LABEL)[0]!;
    (restore.props.onClick as () => void)();
    (close.props.onClick as () => void)();
    expect(seen).toEqual(["restore", "close"]);
    expect(restore.props.type).toBe("button");
  });
  test("below 768 px the tray is one bottom-sheet handle; its list is out of the tab order until opened", () => {
    const out = html([item("a", { status: "needs" }), item("b"), item("c"), item("d")], { narrow: true });
    expect(out).toContain('data-tray="sheet"');
    expect(out).toContain("4 minimized chats · 1 need you");
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("inert");
    expect(out).toContain("min-h-11"); // 44 px touch target
    expect(out).toContain("pb-[env(safe-area-inset-bottom)]");
    expect(out).not.toContain("more minimized");
    expect(out).toContain("motion-reduce:transition-none");
  });
});

describe("the minimize shortcut", () => {
  const e = (over: Partial<Parameters<typeof trayKey>[0]> = {}) => ({ code: "KeyM", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false, ...over });
  test("⌥M minimizes; Esc, plain M and other modifiers do not; never inside a text field", () => {
    expect(trayKey(e(), false)).toBe(true);
    expect(trayKey(e({ code: "Escape", altKey: false }), false)).toBe(false);
    expect(trayKey(e({ code: "Escape" }), false)).toBe(false);
    expect(trayKey(e({ altKey: false }), false)).toBe(false);
    expect(trayKey(e({ metaKey: true }), false)).toBe(false);
    expect(trayKey(e({ shiftKey: true }), false)).toBe(false);
    expect(trayKey(e({ isComposing: true }), false)).toBe(false);
    expect(trayKey(e(), true)).toBe(false);
  });
  test("it clashes with no sidebar shortcut (⌥L, ⌥H, ⌥N, ⌥1-9, ⌘P, ⌘⇧\\)", () => {
    for (const place of [{ editable: false, inSidebar: true }, { editable: false, inSidebar: false }]) {
      expect(sidebarKey({ key: "µ", ...e() }, place)).toBeNull();
    }
    for (const code of ["KeyL", "KeyH", "KeyN", "Digit1"]) expect(trayKey(e({ code }), false)).toBe(false);
  });
  test("the header button names it for the tooltip and for assistive tech (Alt+M)", () => {
    const out = renderToStaticMarkup(createElement(IconButton, { label: "Minimize chat", kbd: "⌥M", children: "x" }));
    expect(out).toContain('aria-label="Minimize chat"');
    expect(out).toContain("⌥M");
    expect(out).toContain('aria-keyshortcuts="Alt+M"');
  });
});

describe("collapsing the columns reuses the merged state (part 2)", () => {
  test("the chats column keeps its compact state beside the minimized projects strip", () => {
    store();
    expect(readCompact()).toBe(true);
    saveCompact(false);
    expect(readCompact()).toBe(false);
  });
  test("the right dock hides as a whole (remembered) and its cards collapse one by one (remembered)", () => {
    const m = store();
    expect(readDockPref()).toBe(true);
    writeDockPref(false);
    expect(m.get(DOCK_KEY)).toBe("closed");
    expect(readDockPref()).toBe(false);
    writeCollapsed(["session", "work"]);
    expect(readCollapsed()).toEqual(["work", "session"]); // read back in the dock's default order (DOCK_CARD_IDS), whatever order was saved
  });
});
