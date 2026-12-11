import { describe, expect, test } from "bun:test";
import { SidebarMenus } from "../src/web/components/workspace.projects.menus.tsx";
import type { Edit } from "../src/web/lib/workspace.sidebar.ops.ts";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";
import { buildSidebar, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";

// Regression, found in a real browser run: right-click > Move up / Move down on a project row did nothing (not a change of the
// fix/workspace-remove-stale branch; the same on main). The page rebuilds the sidebar model on every render, and opening the
// menu is a render, so the node the menu holds is not in the model it is rendered with; the siblings lookup by identity comes up empty.

// test-only fixtures
const NOW = Date.parse("2026-12-06T12:00:00Z");
const root = (id: string): WorkspaceRoot => ({ id, name: id.split("/").pop()!, path_display: id, manager: false }) as WorkspaceRoot;
const build = () => buildSidebar({ roots: [root("/p/api"), root("/p/web")], doc: emptySidebar(), titleOf: () => "", sort: "manual", filters: NO_FILTERS, query: "", now: NOW, managers: [] });
const noop = () => {};

describe("project menu Move up / Move down", () => {
  test("act on a node from an earlier render of the model (one render later, as the page does)", () => {
    const clicked = build().flat.find((n) => n.root.id === "/p/web")!; // the row the owner right-clicked
    const edits: Edit[] = [];
    // SidebarMenus has no hooks, so calling it returns the <ContextMenu items=…> element without a renderer.
    const el = SidebarMenus({
      menu: { kind: "project", at: { x: 1, y: 1 }, node: clicked }, doc: emptySidebar(), model: build(), editable: true, setMenu: noop, apply: (e: Edit) => { edits.push(e); }, onReorder: noop,
      worktree: null, onRemoveWorktree: noop, onArchiveChat: noop, onDeleteChat: noop, onHidden: noop, onRenameProject: noop, onRemoveProject: noop, onNewChat: noop, onNewGroup: noop, onRename: noop, onDelete: noop, onClosed: noop,
    } as Parameters<typeof SidebarMenus>[0])!;
    const items = (el as { props: { items: { id: string; onSelect: () => void }[] } }).props.items;
    items.find((i) => i.id === "up")!.onSelect();
    expect(edits).toHaveLength(1);
    const after = edits[0]!(emptySidebar());
    expect(after.order.indexOf("/p/web")).toBeLessThan(after.order.indexOf("/p/api")); // web moved above api
  });

  const itemsOf = (menu: Parameters<typeof SidebarMenus>[0]["menu"], model: ReturnType<typeof build>, apply: (e: Edit) => void = noop, doc = emptySidebar()) => {
    const el = SidebarMenus({
      menu, doc, model, editable: true, setMenu: noop, apply, onReorder: noop,
      worktree: null, onRemoveWorktree: noop, onArchiveChat: noop, onDeleteChat: noop, onHidden: noop, onRenameProject: noop, onRemoveProject: noop, onNewChat: noop, onNewGroup: noop, onRename: noop, onDelete: noop, onClosed: noop,
    } as Parameters<typeof SidebarMenus>[0])!;
    return (el as { props: { items: { id: string; label: string; onSelect: () => void }[] } }).props.items;
  };

  test("Move down from a stale node moves the first row below the second", () => {
    const clicked = build().flat.find((n) => n.root.id === "/p/api")!;
    const edits: Edit[] = [];
    itemsOf({ kind: "project", at: { x: 1, y: 1 }, node: clicked }, build(), (e) => edits.push(e)).find((i) => i.id === "down")!.onSelect();
    const after = edits[0]!(emptySidebar());
    expect(after.order.indexOf("/p/web")).toBeLessThan(after.order.indexOf("/p/api"));
  });

  test("the menu reads pin state from the current model, not from the render that opened it", () => {
    const clicked = build().flat.find((n) => n.root.id === "/p/api")!; // not pinned when right-clicked
    const pinnedNow = buildSidebar({ roots: [root("/p/api"), root("/p/web")], doc: { ...emptySidebar(), pins: ["/p/api"] }, titleOf: () => "", sort: "manual", filters: NO_FILTERS, query: "", now: NOW, managers: [] });
    const labels = itemsOf({ kind: "project", at: { x: 1, y: 1 }, node: clicked }, pinnedNow).map((i) => i.label);
    expect(labels).toContain("Unpin");
    expect(labels).not.toContain("Pin to top");
  });

  test("a row that left the model falls back to the node the menu holds (no crash)", () => {
    const clicked = build().flat[0]!;
    const empty = buildSidebar({ roots: [], doc: emptySidebar(), titleOf: () => "", sort: "manual", filters: NO_FILTERS, query: "", now: NOW, managers: [] });
    expect(itemsOf({ kind: "project", at: { x: 1, y: 1 }, node: clicked }, empty).map((i) => i.id)).toContain("pin");
  });
});
