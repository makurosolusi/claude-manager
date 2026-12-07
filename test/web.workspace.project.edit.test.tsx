import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarMenus } from "../src/web/components/workspace.projects.menus.tsx";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";
import { buildSidebar, NO_FILTERS, removeProjectBlock, visibleChats } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar, removeProjects, restoreProjects, setAlias } from "../src/web/lib/workspace.sidebar.ops.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-06T12:00:00Z");
const root = (id: string): WorkspaceRoot => ({ id, name: id.split("/").pop()!, path_display: id, manager: false }) as WorkspaceRoot;
const mgr = (id: string, cwd: string, status: string, workers = 0) => ({ id, cwd, status, workers, createdAt: "2026-12-06T10:00:00Z", lastEventAt: `2026-12-06T11:0${id.slice(-1)}:00Z` }) as ManagerRow;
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

  const menu = (node: ReturnType<typeof build>["flat"][number], doc = emptySidebar()) => renderToStaticMarkup(createElement(SidebarMenus, {
    menu: { kind: "project", at: { x: 1, y: 1 }, node }, doc, model: build({ doc }), editable: true, setMenu: noop, apply: noop, onReorder: noop, worktree: null, onRemoveWorktree: noop,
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
    const busy = build({ managers: [mgr("c1", "/p/api", "working")] }).flat[0]!;
    expect(menu(busy)).toMatch(/disabled=""[^>]*>.*Remove from Workspace….*running/);
  });
});

describe("+N more expands the chat sub-rows", () => {
  const managers = [1, 2, 3, 4, 5, 6].map((n) => mgr(`c${n}`, "/p/api", "waiting"));
  const model = build({ managers });
  const node = model.flat.find((n) => n.root.id === "/p/api")!;

  test("visibleChats lists two, or all of them newest first once opened", () => {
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
