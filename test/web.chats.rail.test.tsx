import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompactChats, CompactToggle } from "../src/web/components/workspace.rail.compact.tsx";
import { ResizableRail } from "../src/web/components/workspace.rail.resize.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { CHATS_RAIL_KEY, ChatsRailContext, RAIL_COMPACT_ATTR, RAIL_NARROW_PX, readCompact, saveCompact } from "../src/web/lib/workspace.chats.rail.ts";
import { CHATS_OPEN_KEY, TREE_HEIGHT_KEY } from "../src/web/lib/workspace.chats.panel.ts";
import { sidebarKey } from "../src/web/lib/workspace.sidebar.keys.ts";

const g = globalThis as unknown as { localStorage?: unknown; matchMedia?: unknown };
const saved = { localStorage: g.localStorage, matchMedia: g.matchMedia };
afterEach(() => { g.localStorage = saved.localStorage; g.matchMedia = saved.matchMedia; });
const noop = () => {};
// test-only fixtures
const root = { id: "/p/portal-tools", name: "portal-tools", path_display: "~/portal-tools", manager: false, openedAt: "2026-12-17T00:00:00Z", kind: "repo" } as never;
const connection = { view: { state: "connection", login: { state: "idle" } }, err: null } as never;
const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  return m;
};
/** A viewport of `width` px: matchMedia answers min-width and max-width queries like a browser would. */
const viewport = (width: number) => {
  g.matchMedia = (q: string) => {
    const n = Number(/(\d+)px/.exec(q)?.[1]);
    return { matches: q.includes("min-width") ? width >= n : width <= n, addEventListener: noop, removeEventListener: noop };
  };
};
const rail = () => renderToStaticMarkup(createElement(WorkspaceRail, { roots: [root], root, chatId: undefined, recents: { live: [], past: [], loaded: true, more: false, loadMore: noop }, onNavigate: noop, auth: connection }));
const key = (code: string, over: Partial<Parameters<typeof sidebarKey>[0]> = {}) => sidebarKey({ key: "", code, metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false, ...over }, { editable: false, inSidebar: true });

describe("compact chats rail", () => {
  const html = () => renderToStaticMarkup(createElement(ChatsRailContext.Provider, { value: { collapsed: true, compact: true, toggle: noop } },
    createElement(CompactChats, { project: { name: "portal-tools", path: "~/portal-tools" }, newChatHref: "#/workspace?root=x", archived: false, onArchived: noop, onNavigate: noop })));
  test("icon-only entries carry a name and a tooltip: chip, expand, New chat, Archived chats; no Tasks or status", () => {
    const out = html();
    for (const name of ["Show chats", "Chats in portal-tools", "New chat", "Archived chats"]) expect(out).toContain(`aria-label="${name}"`);
    expect(out).not.toContain("Tasks");
    expect(out).not.toContain("Claude connected");
    expect(out).toContain(">PT<"); // the project chip replaces the "Chats in <project>" header
    expect(out).toContain("⌥L"); // the expand button's tooltip names its shortcut
    expect(out).not.toContain("truncate"); // nothing in the 52 px column is text that could be cut
    expect((out.match(/role="tooltip"/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });
  test("the compact toggle shows in the wide column only while the projects pane is collapsed", () => {
    expect(renderToStaticMarkup(createElement(CompactToggle))).toBe("");
    const on = renderToStaticMarkup(createElement(ChatsRailContext.Provider, { value: { collapsed: true, compact: false, toggle: noop } }, createElement(CompactToggle)));
    expect(on).toContain('aria-label="Compact chats"');
  });
});

describe("compact state is remembered per machine", () => {
  test("compact by default; the wide choice survives; blocked storage falls back to compact", () => {
    store();
    expect(readCompact()).toBe(true);
    saveCompact(false);
    expect(readCompact()).toBe(false);
    saveCompact(true);
    expect(readCompact()).toBe(true);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readCompact()).toBe(true);
    expect(() => saveCompact(false)).not.toThrow();
  });
  test("the value is stored under its own key", () => {
    const m = store();
    saveCompact(false);
    expect(m.get(CHATS_RAIL_KEY)).toBe("wide");
  });
});

describe("auto-collapse on narrow screens", () => {
  test("at the breakpoint the rail is the projects strip with a compact chats column, saved state or not", () => {
    store({ [CHATS_RAIL_KEY]: "wide" });
    viewport(RAIL_NARROW_PX - 1);
    const out = rail();
    expect(out).toContain('aria-label="Show chats"');
    expect(out).not.toContain("Search chats");
  });
  test("from the breakpoint up the projects pane stays open", () => {
    store({ [CHATS_OPEN_KEY]: "open" }); // the chats panel starts closed
    viewport(RAIL_NARROW_PX);
    const out = rail();
    expect(out).not.toContain('aria-label="Show chats"');
    expect(out).toContain("Search chats");
  });
  test("below 1024 px the rail is the drawer: always the full pane", () => {
    store({ [CHATS_OPEN_KEY]: "open" });
    viewport(800);
    expect(rail()).toContain("Search chats");
  });
});

describe("the projects' share while the chat history is open", () => {
  const section = () => rail().match(/<section[^>]*aria-label="Projects"[^>]*>/)![0];
  test("up to 62% in a wide window with no height of his own; the phone and mid sizes as before", () => {
    store({ [CHATS_OPEN_KEY]: "open" });
    viewport(1440);
    for (const c of ["lg:max-h-[62%]", "max-h-[50%]", "max-sm:max-h-[42%]"]) expect(section()).toContain(c);
    expect(section()).not.toContain("style=");
  });
  test("a height he dragged wins, without a limit", () => {
    store({ [CHATS_OPEN_KEY]: "open", [TREE_HEIGHT_KEY]: "300" });
    viewport(1440);
    expect(section()).toContain('style="height:300px"');
    expect(section()).not.toContain("max-h-");
  });
});

describe("the width change", () => {
  test("the aside eases its width over 150 ms, not for reduced motion, and the compact state sets the narrow width", () => {
    const out = renderToStaticMarkup(createElement(ResizableRail, null, "x"));
    expect(out).toContain("--rail-w:300px");
    for (const c of ["has-[[data-rail-compact]]:w-26", "motion-safe:transition-[width]", "motion-safe:duration-150"]) expect(out).toContain(c);
    expect(RAIL_COMPACT_ATTR).toBe("data-rail-compact");
  });
});

describe("shortcut", () => {
  test("⌥L is the chats rail toggle, by physical key, and nothing else claims it", () => {
    expect(key("KeyL")).toEqual({ kind: "rail" });
    expect(key("KeyH")).toEqual({ kind: "chats" });
    expect(key("KeyN")).toEqual({ kind: "next-needs" });
    expect(key("KeyL", { altKey: false })).toBeNull();
    expect(key("KeyL", { metaKey: true })).toBeNull();
    expect(key("KeyL", { shiftKey: true })).toBeNull();
    expect(sidebarKey({ key: "l", code: "KeyL", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false }, { editable: true, inSidebar: true })).toBeNull(); // never from a text field
    expect(sidebarKey({ key: "l", code: "KeyL", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false }, { editable: false, inSidebar: false })).toBeNull(); // nor from elsewhere on the page
  });
});
