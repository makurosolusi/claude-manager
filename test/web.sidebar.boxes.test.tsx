import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { GROUP_BOX, SELECTED, SELECTED_PARENT } from "../src/web/components/workspace.projects.box.ts";
import { chatsKey, ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { buildSidebar, NO_FILTERS, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1741: a group is one box, a project one section, and only what he is in is filled. T-1800: by background, never by lines.

// test-only fixtures
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const noop = () => {};
const mgr = (name: string, cwd: string, hours = 2) =>
  ({ id: `c-${name}`, cwd, status: "waiting", exit: null, title: `Chat of ${name}`, callName: name, animal: "kangaroo", agent: "manager", createdAt: ago(hours + 1), lastEventAt: ago(hours) }) as unknown as ManagerRow;
const input = (over: Partial<ModelInput> = {}): ModelInput => ({
  roots: ["/p/api", "/p/web"].map((id) => ({ id, name: id.slice(3), path_display: id })), doc: emptySidebar(), managers: [mgr("koala", "/p/api")], titleOf: (m) => m.title ?? m.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, ...over,
});
const element = (over: Partial<ModelInput>, props: object, handlers: object) => createElement(ProjectsTree, {
  model: buildSidebar(input(over)), selected: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
  ...props, handlers: { onOpen: noop, onMenu: noop, ...handlers },
} as never);
const tree = (over: Partial<ModelInput> = {}, props: object = {}, handlers: object = {}) => renderToStaticMarkup(element(over, props, handlers));
const items = (html: string) => [...html.matchAll(/<li role="treeitem"[^>]*>/g)].map((m) => m[0]);
const item = (html: string, id: string) => items(html).find((li) => li.includes(`data-tree-id="${id}"`))!;
const count = (html: string, part: string) => html.split(part).length - 1;

describe("one highlight", () => {
  const open = { chatsOpen: () => true };
  const at = (handlers: object, chatId?: string) => tree({}, { selected: "/p/api" }, { chatId, ...handlers });

  const full = (html: string) => count(html, ` ${SELECTED.split(" ")[0]} `);
  const quiet = (html: string) => count(html, SELECTED_PARENT.split(" ")[0]!);

  test("the open chat is on screen: its row is filled, its project quieter, no bar", () => {
    const html = at(open, "c-koala");
    expect(item(html, "chat:c-koala")).toContain('aria-current="page"');
    expect(item(html, "/p/api")).toContain('aria-selected="false"');
    expect([full(html), quiet(html)]).toEqual([1, 1]);
    expect(html).not.toContain("w-[3px]");
  });

  test("chats folded, or no chat open: the project row is filled", () => {
    for (const html of [at({}, "c-koala"), at(open)]) {
      expect(item(html, "/p/api")).toContain('aria-current="page"');
      expect([full(html), quiet(html)]).toEqual([1, 0]);
    }
  });
});

describe("the chat count of a project", () => {
  test("a click on it opens its chats without opening the project, and Tab comes back to that project", async () => {
    const restore = installTinyDom();
    try {
      const calls: unknown[] = [];
      const box = tinyBox();
      const root = createRoot(box);
      flushSync(() => root.render(element({}, { selected: "/p/web" }, { onOpen: () => calls.push("open"), onChats: (...a: unknown[]) => calls.push(a) })));
      const tabStop = () => [...markupOf(box).matchAll(/data-tree-id="([^"]*)"[^<]*?tabindex="0"/g)].map((m) => m[1]);
      expect(tabStop()).toEqual(["/p/web"]);
      flushSync(() => press(box, "1 chat in api, folded"));
      expect(calls).toEqual([["/p/api", true]]);
      expect(tabStop()).toEqual(["/p/api"]);
      flushSync(() => root.unmount());
      await new Promise((done) => setTimeout(done, 30)); // React finishes the unmount while the page still stands
    } finally { restore(); }
  });

  test("→ opens and ← folds; otherwise the key moves as on any row", () => {
    expect(item(tree(), "/p/api")).toContain('data-chats="folded"');
    expect(item(tree({}, {}, { chatsOpen: () => true }), "/p/api")).toContain('data-chats="open"');
    expect(item(tree(), "/p/web")).not.toContain("data-chats");
    expect([chatsKey("ArrowRight", "folded"), chatsKey("ArrowLeft", "open")]).toEqual([true, false]);
    expect([chatsKey("ArrowRight", "open"), chatsKey("ArrowLeft", "folded"), chatsKey("ArrowRight", undefined), chatsKey("Enter", "open")]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("boxes", () => {
  const doc = { ...emptySidebar(), groups: [{ id: "g1", name: "Now", color: "teal" as const, collapsed: false }], member: { "/p/api": "g1" } };

  test("each group, Ungrouped too, is one box; with no groups made there is none", () => {
    const html = tree({ doc });
    const groups = items(html).filter((li) => li.includes('data-tree-id="group:'));
    expect(groups).toHaveLength(2);
    for (const li of groups) expect(li).toContain(GROUP_BOX);
    expect(GROUP_BOX).not.toMatch(/\bborder/);
    expect(tree()).not.toContain(GROUP_BOX);
    expect(tree()).not.toContain('data-tree-id="group:');
  });

  test("the projects under Others stand one level down and at no extra indent", () => {
    const roots = ["/p/api", "/p/old1", "/p/old2"].map((id) => ({ id, name: id.slice(3), path_display: id }));
    const lastActive = { "/p/api": ago(1), "/p/old1": ago(24 * 60), "/p/old2": ago(24 * 60) };
    const html = tree({ roots, lastActive, known: true, managers: [] } as Partial<ModelInput>);
    expect(items(html).find((li) => li.includes('data-tree-id="others:'))).toContain('aria-level="1"');
    expect(item(html, "/p/old1")).toContain('aria-level="2"');
    expect(html).not.toMatch(/<ul role="group" class="[^"]*\bp[lx]-[2-9]/);
  });
});
