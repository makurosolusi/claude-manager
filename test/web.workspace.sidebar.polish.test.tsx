import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import type { OutsideSession } from "../src/managers/outside.sessions.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ChatsDivider } from "../src/web/components/workspace.chats.divider.tsx";
import { CHATS_OPEN_KEY, clampTreeHeight, PANE_MIN_PX, paneKeyHeight, readChatsOpen, readTreeHeight, saveChatsOpen, saveTreeHeight } from "../src/web/lib/workspace.chats.panel.ts";
import { sidebarKey } from "../src/web/lib/workspace.sidebar.keys.ts";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { ResizableRail } from "../src/web/components/workspace.rail.resize.tsx";
import { managerMarkOf } from "../src/web/lib/workspace.manager.mark.ts";
import { clampRailWidth, RAIL_DEFAULT_PX, RAIL_MAX_PX, RAIL_MIN_PX, RAIL_WIDTH_KEY, railKeyWidth, readRailWidth, saveRailWidth } from "../src/web/lib/workspace.rail.width.ts";
import { buildSidebar, terminalLine, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";

// test-only fixtures
const team = (id: string, over: Partial<DivisionView> = {}) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), manager: "manager", agent: `${id}-manager`, implicit: false, color: null, ...over }) as DivisionView;
const FRONT = team("frontend");
const DEFAULT = team("default", { name: "Default", agent: "manager", implicit: true });
const NOW = Date.parse("2026-12-06T12:00:00Z");
const out = (over: Partial<OutsideSession>) => ({ sessionId: "s1", title: "T", cwd: "/p", status: "idle", workers: 0, lastTs: null, mainAgent: null, kind: "session", ...over }) as OutsideSession;

describe("manager mark", () => {
  test("Default manager is on Default; a division manager has its own name, division and colour", () => {
    const max = managerMarkOf("manager", [DEFAULT, FRONT])!;
    expect(max.label).toMatch(/^Run by .+ · Default$/);
    const f = managerMarkOf("frontend-manager", [DEFAULT, FRONT])!;
    expect(f.label).toMatch(/^Run by .+ · Frontend$/);
    expect(f.label).not.toBe(max.label);
    expect(f.dot).toMatch(/^bg-/);
    expect(managerMarkOf("rnd-manager", [])!.label).toMatch(/ · rnd$/); // teams not loaded yet: the id names it
  });
  test("plain Claude and unknown agents have no manager mark", () => {
    expect(managerMarkOf(undefined, [FRONT])).toBeNull();
    expect(managerMarkOf("claude", [FRONT])).toBeNull();
    expect(managerMarkOf("coder", [FRONT])).toBeNull();
  });
  test("a terminal session carries an agent only when a manager runs it", () => {
    expect(terminalLine(out({ kind: "session" })).agent).toBeUndefined();
    expect(terminalLine(out({ kind: "manager", mainAgent: "manager" })).agent).toBe("manager");
    expect(terminalLine(out({ kind: "manager", mainAgent: "frontend-manager" })).agent).toBe("frontend-manager");
    expect(terminalLine(out({ kind: "manager", mainAgent: "custom-main" })).agent).toBe("manager");
  });
  test("sidebar rows: manager chat and terminal manager show a face, a plain chat a neutral icon", () => {
    const r = { id: "/p", name: "p", path_display: "/p" };
    const r2 = { id: "/q", name: "q", path_display: "/q" };
    const m = (id: string, agent: string) => ({ id, cwd: "/p", status: "idle", agent, createdAt: "2026-12-06T10:00:00Z", lastEventAt: "2026-12-06T11:00:00Z" }) as unknown as ManagerRow;
    const model = buildSidebar({ roots: [r, r2], doc: emptySidebar(), managers: [m("a", "frontend-manager"), { ...m("b", "claude"), cwd: "/q" }], titleOf: (x) => x.id,
      terminal: [out({ sessionId: "t1", kind: "manager", mainAgent: "manager" })], sort: "manual", filters: NO_FILTERS, query: "", now: NOW });
    const html = renderToStaticMarkup(createElement(ProjectsTree, { model, selected: undefined, chatId: undefined, now: NOW, editable: false, folded: new Set(), onFold: () => {}, renaming: null, setRenaming: () => {}, apply: () => {}, onReorder: () => {}, onGroupMenu: () => {},
      handlers: { onOpen: () => {}, onNewChat: () => {}, onMenu: () => {}, onChatMenu: () => {}, teams: [DEFAULT, FRONT] } } as never));
    expect(html).toContain("Run by ");
    expect(html).not.toMatch(/<svg[^>]*aria-label="Run by [^"]+ · Default"/); // Default's chats carry no mark; the treeitem label still names it
    expect(html).toMatch(/aria-label="Run by [^"]+ · Frontend"/);
    expect(html).toContain('aria-label="Claude chat"');
  });
  test("a Default chat has no division mark and its avatar tooltip says who runs it; a division chat keeps the mark", () => {
    const m = (id: string, agent: string) => ({ id, cwd: "/p", status: "idle", agent, callName: "kambing", animal: "kambing", createdAt: "2026-12-06T10:00:00Z", lastEventAt: "2026-12-06T11:00:00Z" }) as unknown as ManagerRow;
    const render = (agent: string) => renderToStaticMarkup(createElement(ProjectsTree, { model: buildSidebar({ roots: [{ id: "/p", name: "p", path_display: "/p" }], doc: emptySidebar(), managers: [m("a", agent)], titleOf: (x) => x.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW }), selected: undefined, chatId: undefined, now: NOW, editable: false, folded: new Set(), onFold: () => {}, renaming: null, setRenaming: () => {}, apply: () => {}, onReorder: () => {}, onGroupMenu: () => {},
      handlers: { onOpen: () => {}, onNewChat: () => {}, onMenu: () => {}, onChatMenu: () => {}, teams: [DEFAULT, FRONT] } } as never));
    const def = render("manager");
    expect(def).not.toMatch(/<svg[^>]*aria-label="Run by /);
    expect(def).toMatch(/title="kambing · Run by [^"]+ · Default"/);
    const front = render("frontend-manager");
    expect(front).toMatch(/aria-label="Run by [^"]+ · Frontend"/);
    expect(front).toMatch(/title="kambing · Run by [^"]+ · Frontend"/);
  });
});

describe("sidebar width", () => {
  test("clamps between 240 px and the smaller of 560 px and 45 vw", () => {
    expect(clampRailWidth(100, 1600)).toBe(RAIL_MIN_PX);
    expect(clampRailWidth(900, 1600)).toBe(RAIL_MAX_PX);
    expect(clampRailWidth(900, 1000)).toBe(450);
    expect(clampRailWidth(300, 400)).toBe(RAIL_MIN_PX);
    expect(clampRailWidth(NaN, 1600)).toBe(RAIL_DEFAULT_PX);
    expect(clampRailWidth(321.4, 1600)).toBe(321);
  });
  test("keys step 16 px, Home and End jump to the ends, others are ignored", () => {
    expect(railKeyWidth("ArrowRight", 300)).toBe(316);
    expect(railKeyWidth("ArrowLeft", 300)).toBe(284);
    expect(clampRailWidth(railKeyWidth("Home", 300)!, 1600)).toBe(RAIL_MIN_PX);
    expect(clampRailWidth(railKeyWidth("End", 300)!, 1600)).toBe(RAIL_MAX_PX);
    expect(railKeyWidth("a", 300)).toBeNull();
  });
  describe("persistence", () => {
    const store = new Map<string, string>();
    const g = globalThis as unknown as { localStorage?: unknown };
    const saved = g.localStorage;
    afterEach(() => { store.clear(); g.localStorage = saved; });
    test("saves and reads back; garbage or none gives the default", () => {
      g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
      expect(readRailWidth()).toBe(RAIL_DEFAULT_PX);
      saveRailWidth(412);
      expect(store.get(RAIL_WIDTH_KEY)).toBe("412");
      expect(readRailWidth()).toBe(412);
      store.set(RAIL_WIDTH_KEY, "abc");
      expect(readRailWidth()).toBe(RAIL_DEFAULT_PX);
    });
  });
  test("the handle is a vertical separator with its range, hidden while the strip is collapsed", () => {
    const html = renderToStaticMarkup(createElement(ResizableRail, { children: "x" }));
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('aria-valuenow="300"');
    expect(html).toContain('aria-valuemin="240"');
    expect(html).toContain('aria-valuemax="560"');
    expect(html).toContain("group-has-[[data-rail-collapsed]]/rail:hidden");
  });
});

describe("chats panel", () => {
  const store = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown };
  const saved = g.localStorage;
  afterEach(() => { store.clear(); g.localStorage = saved; });
  const fake = () => { g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }; };
  test("the height keeps 120 px for both the tree and the chats", () => {
    expect(clampTreeHeight(10, 800)).toBe(PANE_MIN_PX);
    expect(clampTreeHeight(790, 800)).toBe(800 - PANE_MIN_PX);
    expect(clampTreeHeight(333.4, 800)).toBe(333);
    expect(clampTreeHeight(NaN, 800)).toBe(PANE_MIN_PX);
    expect(paneKeyHeight("ArrowDown", 300)).toBe(316);
    expect(paneKeyHeight("ArrowUp", 300)).toBe(284);
    expect(clampTreeHeight(paneKeyHeight("End", 300)!, 800)).toBe(680);
    expect(paneKeyHeight("x", 300)).toBeNull();
  });
  test("open state and height persist; reset removes the height; default is open", () => {
    fake();
    expect(readChatsOpen()).toBe(true);
    expect(readTreeHeight()).toBeNull();
    saveChatsOpen(false);
    saveTreeHeight(340);
    expect(store.get(CHATS_OPEN_KEY)).toBe("closed");
    expect(readChatsOpen()).toBe(false);
    expect(readTreeHeight()).toBe(340);
    saveTreeHeight(null);
    expect(readTreeHeight()).toBeNull();
    saveChatsOpen(true);
    expect(readChatsOpen()).toBe(true);
  });
  test("the divider is a horizontal separator", () => {
    const html = renderToStaticMarkup(createElement(ChatsDivider, { tree: { current: null }, panel: { open: true, toggle: () => {}, height: 300, setHeight: () => {} } }));
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="horizontal"');
    expect(html).toContain('aria-valuenow="300"');
    expect(html).toContain('aria-valuemin="120"');
  });
  test("⌥H folds the chats from the sidebar or body only, never from a text field", () => {
    const e = { key: "h", code: "KeyH", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false };
    expect(sidebarKey(e, { editable: false, inSidebar: true })).toEqual({ kind: "chats" });
    expect(sidebarKey(e, { editable: true, inSidebar: true })).toBeNull();
    expect(sidebarKey(e, { editable: false, inSidebar: false })).toBeNull();
  });
});
