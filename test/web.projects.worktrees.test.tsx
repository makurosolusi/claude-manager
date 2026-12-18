import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { buildSidebar, NO_FILTERS, TEMP_IDLE_DAYS, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const root = (id: string, kind?: WorkspaceRoot["kind"]): WorkspaceRoot => ({ id, name: id.split("/").pop()!, path_display: id, kind });
const chip = (branch: string, over: object = {}) => ({ branch, dirty: false, main: false, repo: "/p/api", merged: false, ...over });

function model(over: Partial<ModelInput> = {}) {
  return buildSidebar({
    roots: [root("/p/api"), root("/p/api-wt1", "worktree"), root("/p/api-wt2", "worktree"), root("/private/tmp/cwd1", "temp"), root("/private/tmp/old", "temp"), root("/gone/w1", "missing"), root("/gone/w2", "missing")],
    doc: emptySidebar(), managers: [], titleOf: (m) => m.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW,
    git: { "/p/api": { branch: "main", dirty: false, main: true, repo: null }, "/p/api-wt1": chip("feat/a", { merged: true }), "/p/api-wt2": chip("feat/b", { dirty: true }) },
    lastActive: { "/p/api-wt1": ago(1), "/private/tmp/cwd1": ago(2), "/private/tmp/old": ago(TEMP_IDLE_DAYS + 1), "/gone/w1": ago(3) },
    ...over,
  });
}

test("worktrees nest under their repo; temp and missing leave the tree for their own list", () => {
  const m = model();
  expect(m.flat.map((p) => p.root.id)).toEqual(["/p/api"]);
  expect(m.flat[0]!.worktrees.map((w) => w.root.id).sort()).toEqual(["/p/api-wt1", "/p/api-wt2"]);
  expect(m.temp.map((p) => p.root.id)).toEqual(["/private/tmp/cwd1", "/gone/w1"]); // by name, never by activity
});

test("temp projects idle over a week, and missing ones with no activity, drop out; a live one stays", () => {
  const ids = (m: ReturnType<typeof model>) => m.temp.map((p) => p.root.id);
  expect(ids(model())).toEqual(["/private/tmp/cwd1", "/gone/w1"]);
  expect(ids(model())).not.toContain("/private/tmp/old");
  expect(ids(model())).not.toContain("/gone/w2");
  const live = model({ managers: [{ id: "c1", cwd: "/private/tmp/old", status: "working", createdAt: ago(0), lastEventAt: ago(0) } as never] });
  expect(ids(live)).toContain("/private/tmp/old");
});

test("temp projects are hidden from search; a chat waiting in one still reaches the bell", () => {
  expect(model({ query: "cwd1" }).temp).toEqual([]);
  const needs = model({ managers: [{ id: "c1", cwd: "/private/tmp/cwd1", status: "needs_you", createdAt: ago(0), lastEventAt: ago(0) } as never] });
  expect(needs.attention.map((a) => a.root)).toEqual(["/private/tmp/cwd1"]);
});

function html(m: ReturnType<typeof model>, tempOpen: boolean): string {
  const noop = () => {};
  return renderToStaticMarkup(createElement(ProjectsTree, {
    model: m, selected: undefined, chatId: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
    handlers: { onOpen: noop, onNewChat: noop, onMenu: noop, onChatMenu: noop }, temp: { open: tempOpen, onToggle: noop, cleaning: false, onClean: noop },
  }));
}

test("the tree renders branches under the repo with a count row, markers, and a folded 'Temporary & removed' group", () => {
  const out = html(model(), false);
  expect(out).toContain('aria-label="2 worktrees in api, shown"');
  expect(out).toMatch(/aria-label="feat\/a"/);
  expect(out).toContain(">merged<"); // wt1 is merged
  expect(out).toContain('aria-label="Uncommitted changes"'); // wt2 is dirty
  expect(out).toMatch(/aria-expanded="false" aria-label="Temporary &amp; removed, 2 projects"/);
  expect(out).not.toContain("cwd1"); // folded: its rows are not rendered
  expect(out).toContain("Clean up now"); // the header button
});

test("opened, the group lists its projects and a keyboard-reachable Clean up now row", () => {
  const out = html(model(), true);
  expect(out).toMatch(/aria-expanded="true" aria-label="Temporary &amp; removed, 2 projects"/);
  expect(out).toContain('aria-label="cwd1"');
  expect(out).toContain('data-tree-id="temp:clean"');
});

test("a worktree whose repo is not listed gets a made-up parent row, never a top-level row of its own", () => {
  const m = buildSidebar({
    roots: [root("/p/api-wt1", "worktree"), root("/p/api-wt2", "worktree")], doc: emptySidebar(), managers: [], titleOf: (x) => x.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW,
    git: { "/p/api-wt1": chip("feat/a"), "/p/api-wt2": chip("feat/b") }, lastActive: { "/p/api-wt1": ago(1), "/p/api-wt2": ago(2) },
  });
  expect(m.flat.map((p) => [p.root.id, p.root.name, p.synthetic])).toEqual([["/p/api", "api", true]]);
  expect(m.flat[0]!.worktrees.map((w) => w.root.id).sort()).toEqual(["/p/api-wt1", "/p/api-wt2"]);
  expect(m.flat[0]!.at).toBe(ago(1));
  const out = html(m, false);
  expect(out).toContain("not opened");
  expect(out).toContain('aria-label="2 worktrees in api, shown"');
});

test("a chat line puts its title on its own row below the icons and the age, clamped to two lines", () => {
  const out = html(model({ managers: [{ id: "c1", cwd: "/p/api", status: "working", createdAt: ago(0), lastEventAt: ago(0) } as never], titleOf: () => "Relayed by the manager to the whole team" }), false);
  const row = out.slice(out.indexOf('data-tree-id="chat:c1"'));
  expect(row).toContain("flex-col");
  const icons = row.indexOf('<div class="flex min-w-0 items-center gap-2">');
  const title = row.indexOf('title="Relayed by the manager to the whole team"');
  expect(icons).toBeGreaterThan(-1);
  expect(title).toBeGreaterThan(row.indexOf("</div>", icons)); // after the icon row closes
  expect(row.slice(title, title + 200)).toContain("line-clamp-2");
});

test("a chat line writes the manager's call name as text right after its animal avatar", () => {
  const out = html(model({ managers: [{ id: "c1", cwd: "/p/api", status: "working", createdAt: ago(0), lastEventAt: ago(0), callName: "kambing", animal: "kambing" } as never] }), false);
  const row = out.slice(out.indexOf('data-tree-id="chat:c1"'));
  const face = row.indexOf('data-animal="kambing"');
  const name = row.indexOf(">kambing</span>");
  expect(face).toBeGreaterThan(-1);
  expect(name).toBeGreaterThan(face);
  expect(row.slice(name - 80, name)).toContain("truncate");
});
