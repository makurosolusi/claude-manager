import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { buildSidebar, NO_FILTERS, TEMP_IDLE_DAYS, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { leftovers, tidyDue, tidyShown } from "../src/web/lib/workspace.sidebar.others.ts";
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
    model: m, selected: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
    handlers: { onOpen: noop, onMenu: noop }, temp: { open: tempOpen, onToggle: noop },
  }));
}

test("the tree renders branches under the repo with a count row, their state in words, and a folded 'Temporary & removed' group", () => {
  const out = html(model(), false);
  expect(out).toContain('aria-label="2 worktrees in api, shown"');
  expect(out).toMatch(/aria-label="feat\/a"/);
  expect(out).toContain(">Merged<"); // wt1 is merged
  expect(out).toContain(">Uncommitted<"); // wt2 is dirty
  expect(out).toMatch(/aria-expanded="false" aria-label="Temporary &amp; removed, 2 projects"/);
  expect(out).not.toContain("cwd1"); // folded: its rows are not rendered
  expect(out).not.toContain("Clean up now"); // an offer once a month, and an entry in More
});

test("opened, the group lists its projects", () => {
  const out = html(model(), true);
  expect(out).toMatch(/aria-expanded="true" aria-label="Temporary &amp; removed, 2 projects"/);
  expect(out).toContain('aria-label="cwd1"');
});

test("the monthly offer: only from three leftovers on, never one that is in view, pinned or busy", () => {
  const roots = ["a", "b", "c", "d"].map((n) => root(`/private/tmp/${n}`, "temp"));
  const lastActive = Object.fromEntries(roots.map((r) => [r.id, ago(1)]));
  const ids = (over: Partial<ModelInput>, selected?: string) => leftovers(model({ roots, git: {}, lastActive, ...over }), selected).map((p) => p.root.name);
  expect(ids({})).toEqual(["a", "b", "c", "d"]);
  expect(ids({}, "/private/tmp/a")).toEqual(["b", "c", "d"]);
  expect(ids({ doc: { ...emptySidebar(), pins: ["/private/tmp/a"] } })).toEqual(["b", "c", "d"]);
  expect(ids({ managers: [{ id: "c1", cwd: "/private/tmp/b", status: "working", createdAt: ago(0), lastEventAt: ago(0) } as never] })).toEqual(["a", "c", "d"]);
  expect(ids({ roots: roots.slice(0, 2) })).toEqual([]);
  expect(leftovers(model({ roots, git: {}, lastActive }), undefined, ["/private/tmp/a"]).map((p) => p.root.name)).toEqual(["b", "c", "d"]); // off the list already
});

test("the offer comes once a month: answered it is gone, unanswered it goes after a day", () => {
  const at = (days: number, done = false) => ({ at: NOW - days * DAY, done });
  expect([null, at(30), at(30, true), at(0.5)].map((t) => tidyShown(t, NOW))).toEqual([true, true, true, true]);
  expect([at(0.5, true), at(2), at(29, true)].map((t) => tidyShown(t, NOW))).toEqual([false, false, false]);
  expect([tidyDue(null, NOW), tidyDue(at(0.5), NOW), tidyDue(at(31, true), NOW)]).toEqual([true, false, true]);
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
  expect(out).toContain(">Not opened<");
  expect(out).toContain('aria-label="2 worktrees in api, shown"');
});
