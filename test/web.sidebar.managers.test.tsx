import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkView } from "../src/board/work.state.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { GitChip } from "../src/server/workspace.git.ts";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { buildSidebar, NO_FILTERS, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { inKeyOrder, stillKeys } from "../src/web/lib/workspace.still.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";

// T-1146: a project says which of its managers is at work, by face and name, not only "Working".

// test-only fixtures
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const noop = () => {};
const view = (state: WorkView["state"], reason: WorkView["reason"]): WorkView => ({ state, reason, since: null, workers: 0, asks: 0 });
const WORKS = view("working", "turn"), WAITS = view("waiting", "question"), FAILED = view("failed", "crash");
const mgr = (name: string, cwd: string, state?: WorkView, over: object = {}): ManagerRow =>
  ({ id: `c-${name}`, cwd, status: "waiting", exit: null, title: `Chat of ${name}`, callName: name, animal: "kangaroo", agent: "manager", createdAt: ago(30), lastEventAt: ago(2), ...(state ? { board: { line: "", step: null, done: 0, total: 0, stalled: false, debt: 0, card: null, state } } : {}), ...over }) as unknown as ManagerRow;
const input = (managers: ManagerRow[], over: Partial<ModelInput> = {}): ModelInput => ({
  roots: ["/p/api", "/p/web"].map((id) => ({ id, name: id.slice(3), path_display: id })), doc: emptySidebar(), managers, titleOf: (m) => m.title ?? m.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, ...over,
});
const tree = (managers: ManagerRow[], over: Partial<ModelInput> = {}, handlers: object = {}) => renderToStaticMarkup(createElement(ProjectsTree, {
  model: buildSidebar(input(managers, over)), selected: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
  handlers: { onOpen: noop, onMenu: noop, ...handlers },
} as never));
const labels = (html: string) => [...html.matchAll(/<li role="treeitem"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
afterEach(() => setCurrentLang("en"));

describe("the managers of a project", () => {
  test("who works, waits or stopped has a line of its own under the project: face, name, state", () => {
    const html = tree([mgr("kangaroo", "/p/api", WORKS), mgr("koala", "/p/api", WAITS), mgr("lynx", "/p/api", FAILED), mgr("panda", "/p/api")]);
    expect(labels(html)).toEqual(["api, Waiting for you, 1 working, 4 chats in api, folded", "koala, Waiting for you", "lynx, Stopped by an error", "kangaroo, Working", "web"]); // what needs him first
    expect(html).toContain('aria-label="4 chats in api, folded"');
    expect(html.match(/data-animal="kangaroo"/g)).toHaveLength(3);
    expect(text(html)).toContain("🦘 koala · Waiting for you 🦘 lynx · Stopped by an error 🦘 kangaroo · Working");
    setCurrentLang("id");
    expect(text(tree([mgr("koala", "/p/api", WAITS)]))).toContain("koala · Menunggu Anda");
  });

  test("three lines, then \"+2 more\" that opens the rest", () => {
    const html = tree(["a", "b", "c", "d", "e"].map((n) => mgr(`m-${n}`, "/p/api", WORKS)));
    expect(labels(html).filter((l) => l!.startsWith("m-"))).toHaveLength(3);
    expect(text(html)).toContain("+2 more");
    expect(html).toMatch(/aria-label="2 more managers in api"[^>]*aria-expanded="false"/);
  });

  test("nobody busy: the last manager's face and name, then the words the row has now", () => {
    const html = tree([mgr("panda", "/p/api", undefined, { lastEventAt: ago(9) }), mgr("koala", "/p/api")]);
    expect(labels(html)[0]).toBe("api, koala, 2 chats in api, folded");
    expect(text(html)).toContain("koala · 2 chats · 2h ago");
    expect(html).not.toContain("panda");
  });

  test("the name keeps its room: only what stands after it is cut", () => {
    const html = tree([mgr("a-very-long-name-for-one-manager", "/p/api", WAITS)]);
    expect(html).toMatch(/data-slot="who" class="flex max-w-full flex-none"/);
  });

  test("a worktree names its own managers the same way; a plain chat and Central are no managers of the project", () => {
    const git = { "/p/api": { branch: "main", main: true, repo: "/p/api" }, "/p/web": { branch: "fix/pay", main: false, repo: "/p/api" } } as unknown as Record<string, GitChip>;
    const html = tree([mgr("koala", "/p/web", WORKS), mgr("Central", "/p/api", WORKS, { agent: "central" }), mgr("", "/p/api", WORKS, { callName: undefined, animal: undefined, agent: undefined })], { git });
    expect(labels(html)).toEqual(["api, 3 working, 1 chat in api, folded", "1 worktree in api, shown", "fix/pay, koala, Working, 1 chat in fix/pay, folded"]);
  });
});

describe("one manager never looks like two", () => {
  const open = { chatsOpen: () => true };
  const faces = (html: string) => html.match(/data-animal="kangaroo"/g)?.length ?? 0;

  test("the name is drawn once, with the chats folded and open; the label follows", () => {
    for (const state of [WORKS, WAITS, undefined]) {
      expect(faces(tree([mgr("parrot", "/p/api", state)]))).toBe(1);
      expect(faces(tree([mgr("parrot", "/p/api", state)], {}, open))).toBe(1);
    }
    const html = tree([mgr("parrot", "/p/api", WORKS)], {}, open);
    expect(labels(html)).toEqual(["api, 1 chat in api, shown", "Chat of parrot, parrot, Working", "web"]);
    expect(text(html)).not.toContain("1 working");
  });

  test("folded with one busy manager: the row names it with its state, no line below; two keep their lines", () => {
    const one = tree([mgr("parrot", "/p/api", WORKS)]);
    expect(labels(one)).toEqual(["api, parrot, Working, 1 chat in api, folded", "web"]);
    expect(text(one)).toContain("🦘 parrot · Working · 1 chat · 2h ago");
    const two = tree([mgr("parrot", "/p/api", WORKS), mgr("koala", "/p/api", WORKS)]);
    expect(labels(two).slice(0, 3)).toEqual(["api, 2 working, 2 chats in api, folded", "koala, Working", "parrot, Working"]);
  });

  test("the one busy manager of a worktree out of sight keeps its line", () => {
    const git = { "/p/api": { branch: "main", main: true, repo: "/p/api" }, "/p/web": { branch: "fix/pay", main: false, repo: "/p/api" } } as unknown as Record<string, GitChip>;
    const html = tree([mgr("parrot", "/p/web", WORKS)], { git, doc: { ...emptySidebar(), hidden: ["/p/web"] } });
    expect(labels(html)).toEqual(["api, 1 working", "parrot, Working"]);
  });

  test("the state of a chat behind \"+2 more\" stays in the row", () => {
    const five = ["a", "b", "c", "d", "e"].map((n) => mgr(n, "/p/api", WORKS, { lastEventAt: ago(1) }));
    const html = tree([...five, mgr("f", "/p/api", WORKS, { createdAt: ago(40), lastEventAt: ago(20) })], {}, open);
    expect(text(html)).toContain("+1 more");
    expect(labels(html)[0]).toBe("api, 1 working, 6 chats in api, shown");
  });
});

test("while he points at the rows no line joins or leaves; when he looks away they are as they are", () => {
  expect(stillKeys(["a", "b"], ["b", "c"], true)).toEqual(["a", "b"]);
  expect(stillKeys(["a", "b"], ["b", "c"], false)).toEqual(["b", "c"]);
  expect(inKeyOrder(["new", "b", "a"], ["a", "gone", "b"], (k) => k)).toEqual(["a", "b", "new"]);
});
