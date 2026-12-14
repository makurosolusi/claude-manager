import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarMenus } from "../src/web/components/workspace.projects.menus.tsx";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { SidebarDoc } from "../src/server/workspace.sidebar.types.ts";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";
import { buildSidebar, NO_FILTERS, removeProjectBlock, visibleChats } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar, moveProjectBy, removedChanged, removeProjects, restoreProjects, setAlias, setGroup, togglePin } from "../src/web/lib/workspace.sidebar.ops.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-06T12:00:00Z");
const root = (id: string): WorkspaceRoot => ({ id, name: id.split("/").pop()!, path_display: id, manager: false }) as WorkspaceRoot;
const mgr = (id: string, cwd: string, status: string, workers = 0) => ({ id, cwd, status, workers, createdAt: `2026-12-06T10:0${id.slice(-1)}:00Z`, lastEventAt: `2026-12-06T11:0${id.slice(-1)}:00Z` }) as ManagerRow;
const noop = () => {};
const build = (over: Partial<Parameters<typeof buildSidebar>[0]> = {}) => buildSidebar({
  roots: [root("/p/api"), root("/p/web")], doc: emptySidebar(), titleOf: (m) => `chat ${m.id}`, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, managers: [], ...over,
});

describe("rename (alias)", () => {
  test("setAlias trims, resets with null or empty, and never touches other projects", () => {
    let d = setAlias("/p/api", "  Billing  ")(emptySidebar());
    expect(d.alias).toEqual({ "/p/api": "Billing" });
    d = setAlias("/p/web", "Site")(d);
    expect(setAlias("/p/api", null)(d).alias).toEqual({ "/p/web": "Site" });
    expect(setAlias("/p/api", "   ")(d).alias).toEqual({ "/p/web": "Site" });
  });

  test("the row shows the alias; search finds it and the folder name; the folder name stays in the path", () => {
    const doc = setAlias("/p/api", "Billing")(emptySidebar());
    expect(build({ doc }).flat.map((n) => n.root.name)).toEqual(["Billing", "web"]);
    expect(build({ doc, query: "bill" }).flat.map((n) => n.root.id)).toEqual(["/p/api"]);
    expect(build({ doc, query: "api" }).flat.map((n) => n.root.id)).toEqual(["/p/api"]);
    expect(build({ doc: setAlias("/p/api", null)(doc) }).flat[0]!.root.name).toBe("api"); // Reset name
  });
});

describe("remove, undo, restore", () => {
  test("removeProjects / restoreProjects are inverse and keep group, pin and alias for the restore", () => {
    const base = setAlias("/p/api", "Billing")({ ...emptySidebar(), pins: ["/p/api"] });
    const gone = removeProjects(["/p/api", "/p/api"])(base);
    expect(gone.removed).toEqual(["/p/api"]);
    expect(restoreProjects(["/p/api"])(gone)).toEqual(base);
  });

  test("a running chat or its workers block the removal with the reason; an idle project does not", () => {
    const busy = build({ managers: [mgr("c1", "/p/api", "working")] }).flat.find((n) => n.root.id === "/p/api")!;
    expect(removeProjectBlock(busy)).toContain("running");
    const workers = build({ managers: [mgr("c2", "/p/api", "waiting", 2)] }).flat.find((n) => n.root.id === "/p/api")!;
    expect(removeProjectBlock(workers)).not.toBeNull(); // workers count as running
    const idle = build({ managers: [mgr("c3", "/p/web", "waiting")] }).flat.find((n) => n.root.id === "/p/web")!;
    expect(removeProjectBlock(idle)).toBeNull();
  });

  const menu = (node: ReturnType<typeof build>["flat"][number], doc = emptySidebar(), managers: ManagerRow[] = []) => renderToStaticMarkup(createElement(SidebarMenus, {
    menu: { kind: "project", at: { x: 1, y: 1 }, node }, doc, model: build({ doc, managers }), /* the menu reads the row from this model, by id */ editable: true, setMenu: noop, apply: noop, onReorder: noop, worktree: null, onRemoveWorktree: noop,
    onArchiveChat: noop, onDeleteChat: noop, onHidden: noop, onRenameProject: noop, onRemoveProject: noop, onNewChat: noop, onNewGroup: noop, onRename: noop, onDelete: noop, onClosed: noop,
  }));

  test("the project menu offers Rename…, Copy path and Remove from Workspace…; Remove is off with the reason while a chat runs; Reset name only with an alias", () => {
    const idle = build().flat[0]!;
    const html = menu(idle);
    for (const label of ["Rename…", "Copy path", "Remove from Workspace…"]) expect(html).toContain(label);
    expect(html).not.toContain("Reset name");
    expect(html).not.toMatch(/disabled=""/);
    expect(html).not.toMatch(/delete (the )?folder/i);
    expect(menu(idle, setAlias("/p/api", "Billing")(emptySidebar()))).toContain("Reset name");
    const running = [mgr("c1", "/p/api", "working")];
    const busy = build({ managers: running }).flat[0]!;
    expect(menu(busy, emptySidebar(), running)).toMatch(/disabled=""[^>]*>.*Remove from Workspace….*running/);
  });
});

describe("a removed project leaves the sidebar at once (the roots list is read once per page load)", () => {
  const roots = [root("/p/api"), root("/p/web"), root("/p/docs")];

  test("the model drops a project the doc lists as removed, from the tree, the strip's flat list, the count and the bell", () => {
    const managers = [mgr("c1", "/p/api", "needs_you")];
    const before = build({ roots, managers });
    expect(before.flat.map((n) => n.root.id)).toContain("/p/api");
    expect(before.attention.map((a) => a.root)).toEqual(["/p/api"]);
    const gone = build({ roots, managers, doc: removeProjects(["/p/api"])(emptySidebar()) });
    expect(gone.groups.flatMap((g) => g.projects.map((n) => n.root.id))).toEqual(["/p/docs", "/p/web"]); // unplaced: by name
    expect(gone.flat.map((n) => n.root.id)).toEqual(["/p/docs", "/p/web"]);
    expect(gone.total).toBe(2);
    expect(gone.attention).toEqual([]);
  });

  test("Undo / Restore brings the same project back with its pin and alias", () => {
    const base = setAlias("/p/api", "Billing")({ ...emptySidebar(), pins: ["/p/api"] });
    const gone = removeProjects(["/p/api"])(base);
    expect(build({ roots, doc: gone }).flat.map((n) => n.root.id)).not.toContain("/p/api");
    const back = build({ roots, doc: restoreProjects(["/p/api"])(gone) }).flat[0]!;
    expect(back.root.name).toBe("Billing");
    expect(back.pinned).toBe(true);
  });

  test("the project list is read again when the stored removed list changes (a Restore of an earlier removal, another tab), not for other edits", () => {
    expect(removedChanged([], ["/p/api"])).toBe(true); // removed
    expect(removedChanged(["/p/api"], [])).toBe(true); // restored: the server list has it again, the page's copy does not
    expect(removedChanged(["/p/api", "/p/web"], ["/p/web", "/p/api"])).toBe(false); // same set, other order
    expect(removedChanged(["/p/api"], ["/p/web"])).toBe(true);
    expect(removedChanged([], [])).toBe(false);
  });

  test("the other project menu actions already show at once: pin, move to group, move up, rename", () => {
    const d0: SidebarDoc = { ...emptySidebar(), groups: [{ id: "g1", name: "Work", color: "blue" }] };
    const ids = (doc: SidebarDoc) => build({ roots, doc }).flat.map((n) => n.root.id);
    expect(ids(togglePin("/p/docs")(d0))[0]).toBe("/p/docs");
    expect(build({ roots, doc: setGroup("/p/web", "g1")(d0) }).groups.find((g) => g.group?.id === "g1")!.projects.map((n) => n.root.id)).toEqual(["/p/web"]);
    expect(build({ roots, doc: setAlias("/p/web", "Site")(d0) }).flat.map((n) => n.root.name)).toContain("Site");
    const order = moveProjectBy("/p/web", -1, ids(d0), ids(d0))(d0);
    expect(ids(order)).toEqual(["/p/api", "/p/web", "/p/docs"]);
  });
});

describe("+N more expands the chat sub-rows", () => {
  const managers = [1, 2, 3, 4, 5, 6].map((n) => mgr(`c${n}`, "/p/api", "waiting"));
  const model = build({ managers });
  const node = model.flat.find((n) => n.root.id === "/p/api")!;

  test("visibleChats lists two, or all of them newest created first once opened; the open chat always shows", () => {
    expect(visibleChats(node.chats, false, "c1").map((c) => c.id)).toEqual(["c6", "c5", "c1"]);
    expect(visibleChats(node.chats, false).map((c) => c.id)).toEqual(["c6", "c5"]);
    expect(visibleChats(node.chats, true).map((c) => c.id)).toEqual(["c6", "c5", "c4", "c3", "c2", "c1"]);
  });

  test("collapsed, the tree shows '+4 more' as a button-like treeitem that is not expanded", () => {
    const html = renderToStaticMarkup(createElement(ProjectsTree, {
      model, selected: undefined, chatId: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
      handlers: { onOpen: noop, onNewChat: noop, onMenu: noop, onChatMenu: noop },
    }));
    expect(html).toContain("+4 more");
    expect(html).toMatch(/aria-label="4 more chats in api"[^>]*aria-expanded="false"/);
    expect(html).not.toContain("chat c1");
  });
});
