import { describe, expect, test } from "bun:test";
import type { ProjectRow } from "../src/server/dashboard.types.ts";
import { describeProject } from "../src/server/project.path.ts";
import { compressPaths, countCovered, hideImpact } from "../src/web/lib/projects.hidden.ts";
import { parseProjectsMode, projectsModeParams, treeKey } from "../src/web/lib/projects.table.ts";
import {
  buildTree, checkState, DEFAULT_EXPANSION, displayOf, flattenTree, homeOf, selectionPaths, selectRange, toggleExpansion, toggleSelect, type TreeNode,
} from "../src/web/lib/projects.tree.ts";

const HOME = "/Users/me"; // test-only
const ENV = { home: HOME, tmpDirs: ["/var/folders/ab/T", "/private/tmp"] };
const COST = { key: "cost", dir: "desc" } as const;

const row = (project: string, cost: number, over: Partial<ProjectRow> = {}): ProjectRow => ({
  project, ...describeProject(project, ENV), hidden: false, sessions: 1, last_ts: "2026-11-27T10:00:00Z", requests: 10, input: 10, output: 5, cache_read: 80, cache_write: 10, cost_usd: cost, unpriced: 0, spark: [], agents: [], ...over,
});
const ROWS = [
  row(`${HOME}/Documents/spawn`, 1),
  row(`${HOME}/w/acme/web`, 5, { last_ts: "2026-11-27T11:00:00Z" }),
  row(`${HOME}/w/acme/api`, 3),
  row(`${HOME}/w/acme/web/.claude/worktrees/t1`, 2),
  row("/var/folders/ab/T/x1", 0.5),
  row("/var/folders/ab/T/x2", 0.5),
  row("/private/tmp/y", 0.1),
  row(HOME, 0.2),
  row("/opt/svc", 0.3),
];
const find = (ns: readonly TreeNode[], id: string): TreeNode | undefined => {
  for (const n of ns) { if (n.id === id) return n; const f = find(n.children, id); if (f) return f; }
  return undefined;
};

describe("tree build", () => {
  test("home is derived from the display paths", () => {
    expect(homeOf(ROWS)).toBe(HOME);
    expect(displayOf(`${HOME}/w`, HOME)).toBe("~/w");
    expect(displayOf("/opt/svc", HOME)).toBe("/opt/svc");
    expect(homeOf([row("/opt/svc", 1)])).toBeNull();
  });

  test("single-child folder chains compact like VS Code", () => {
    const solo = buildTree([row(`${HOME}/Documents/spawn`, 1)], COST, true);
    expect(solo.map((n) => n.label)).toEqual(["~/Documents/spawn"]);
    const t = buildTree(ROWS, COST, true);
    const top = t[0]!;
    expect([top.label, top.path]).toEqual(["~", HOME]);
    expect(top.children.map((n) => n.label)).toEqual(["w/acme", "Documents/spawn"]);
    const web = find(t, `${HOME}/w/acme/web`)!;
    expect(web.row?.name).toBe("web");
    expect(web.children.map((n) => n.label)).toEqual([".claude/worktrees/t1"]);
  });

  test("aggregates roll up sessions, cost, count and last active", () => {
    const acme = find(buildTree(ROWS, COST, true), `${HOME}/w/acme`)!;
    expect(acme.row).toBeNull();
    expect(acme.agg).toMatchObject({ count: 3, sessions: 3, requests: 30, cost_usd: 10, last_ts: "2026-11-27T11:00:00Z" });
    expect(acme.paths.sort()).toEqual([`${HOME}/w/acme/api`, `${HOME}/w/acme/web`, `${HOME}/w/acme/web/.claude/worktrees/t1`]);
  });

  test("buckets stay last in fixed order; temp can be dropped", () => {
    const t = buildTree(ROWS, COST, true);
    expect(t.map((n) => n.id)).toEqual(["/Users/me", "bucket:other", "bucket:temp", "bucket:home"]);
    const temp = t.find((n) => n.bucket === "temp")!;
    expect(temp.agg.count).toBe(3);
    expect(temp.children.map((n) => n.label)).toEqual(["/var/folders/ab/T", "/private/tmp/y"]);
    expect(buildTree(ROWS, COST, false).some((n) => n.bucket === "temp")).toBe(false);
  });

  test("siblings follow the sort column", () => {
    const rows = [row(`${HOME}/a/x`, 5, { sessions: 1 }), row(`${HOME}/a/y`, 1, { sessions: 9 })];
    expect(buildTree(rows, COST, true)[0]!.children.map((n) => n.label)).toEqual(["x", "y"]);
    expect(buildTree(rows, { key: "sessions", dir: "desc" }, true)[0]!.children.map((n) => n.label)).toEqual(["y", "x"]);
    expect(buildTree(rows, { key: "cost", dir: "asc" }, true)[0]!.children.map((n) => n.label)).toEqual(["y", "x"]);
    expect(buildTree([row(`${HOME}/a/b`, 9), row(`${HOME}/a/a`, 1)], { key: "name", dir: "asc" }, true)[0]!.children.map((n) => n.label)).toEqual(["a", "b"]);
  });
});

describe("expansion and search", () => {
  const t = buildTree(ROWS, COST, true);
  test("default opens the top level; plain folders below it and buckets stay closed", () => {
    const ids = flattenTree(t, DEFAULT_EXPANSION, false).map((r) => r.node.id);
    expect(ids).toContain(`${HOME}/w/acme`); // the folder row shows, collapsed
    expect(ids).toContain(`${HOME}/Documents/spawn`); // a project at level 1
    expect(ids).not.toContain(`${HOME}/w/acme/web`); // inside a closed folder
    const folder = flattenTree(t, toggleExpansion(DEFAULT_EXPANSION, `${HOME}/w/acme`), false).map((r) => r.node.id);
    expect(folder).toContain(`${HOME}/w/acme/web`);
    expect(folder).not.toContain(`${HOME}/w/acme/web/.claude/worktrees/t1`); // a project at level 2 stays closed
    expect(ids).not.toContain("/opt/svc");
    const opened = flattenTree(t, toggleExpansion(DEFAULT_EXPANSION, "bucket:other"), false).map((r) => r.node.id);
    expect(opened).toContain("/opt/svc");
    expect(flattenTree(t, { base: "none", flips: [] }, false)).toHaveLength(t.length);
  });
  test("search opens every ancestor of a match", () => {
    const hit = buildTree(ROWS.filter((r) => r.path_display.includes("acme")), COST, true);
    const flat = flattenTree(hit, { base: "none", flips: [] }, true);
    expect(flat.map((r) => [r.node.label, r.level])).toEqual([["~/w/acme", 0], ["web", 1], [".claude/worktrees/t1", 2], ["api", 1]]);
    expect(flattenTree(hit, { base: "none", flips: [] }, false)).toHaveLength(1); // not searching: the saved state rules
  });
});

describe("selection", () => {
  const t = buildTree(ROWS, COST, true);
  const acme = find(t, `${HOME}/w/acme`)!;
  const api = `${HOME}/w/acme/api`;
  test("checking a folder selects its subtree; partial is indeterminate", () => {
    const s = toggleSelect(new Set(), acme);
    expect(checkState(acme, s)).toBe("all");
    expect(checkState(find(t, HOME)!, s)).toBe("some");
    expect(checkState(acme, toggleSelect(s, find(t, api)!))).toBe("some");
    expect(toggleSelect(s, acme).size).toBe(0); // fully selected toggles off
  });
  test("hide list sends a fully selected folder once, not its children", () => {
    expect(selectionPaths(t, toggleSelect(new Set(), acme))).toEqual({ paths: [`${HOME}/w/acme`], folders: ["~/w/acme"] });
    expect(selectionPaths(t, new Set([api]))).toEqual({ paths: [api], folders: [] });
    const temp = t.find((n) => n.bucket === "temp")!;
    expect(selectionPaths(t, toggleSelect(new Set(), temp)).paths).toEqual(["/var/folders/ab/T", "/private/tmp/y"]); // a bucket is never a path
  });
  test("the ~ row in the Home bucket sends $HOME, which covers every other loaded project", () => {
    const homeRow = find(t, "bucket:home")!.children.find((n) => n.path === HOME)!;
    const sel = toggleSelect(new Set(), homeRow);
    const sent = selectionPaths(t, sel);
    expect(sent).toEqual({ paths: [HOME], folders: [] }); // no children, so no folder note: the dialog must derive the extras itself
    const loaded = ROWS.map((r) => r.project);
    const impact = hideImpact(loaded, compressPaths(sent.paths), sel, HOME);
    expect(impact.broad).toBe(HOME);
    expect(impact.extras).toHaveLength(countCovered(loaded, [HOME]) - 1);
    expect(impact.extras).toContain(`${HOME}/w/acme/api`);
    expect(impact.extras).not.toContain("/opt/svc"); // outside home
  });
  test("selecting only a parent project sends it alone and its child project is reported as an extra", () => {
    const web = `${HOME}/w/acme/web`, child = `${web}/.claude/worktrees/t1`;
    const sent = selectionPaths(t, new Set([web]));
    expect(sent).toEqual({ paths: [web], folders: [] });
    expect(hideImpact(ROWS.map((r) => r.project), sent.paths, new Set([web]), HOME).extras).toEqual([child]);
    // selecting the parent through its checkbox takes the child along, so nothing is left over
    const all = toggleSelect(new Set(), find(t, web)!);
    expect(selectionPaths(t, all)).toEqual({ paths: [web], folders: ["~/w/acme/web"] });
    expect(hideImpact(ROWS.map((r) => r.project), [web], all, HOME).extras).toEqual([]);
  });
  test("overlapping selections compress to the outer path", () => {
    expect(compressPaths([`${HOME}/w/acme/web`, `${HOME}/w/acme`, HOME])).toEqual([HOME]);
  });
  test("shift range covers every row between the two clicks", () => {
    const flat = flattenTree(t, { base: "all", flips: [] }, false);
    const i = flat.findIndex((r) => r.node.id === api), j = flat.findIndex((r) => r.node.id === `${HOME}/Documents/spawn`);
    const s = selectRange(new Set(), flat, j, i, true);
    expect(s.has(api) && s.has(`${HOME}/Documents/spawn`)).toBe(true);
  });
});

describe("tree keys", () => {
  const flat = flattenTree(buildTree(ROWS, COST, true), toggleExpansion(DEFAULT_EXPANSION, `${HOME}/w/acme`), false);
  const web = flat.findIndex((r) => r.node.id === `${HOME}/w/acme/web`);
  test("arrows move, expand and climb", () => {
    expect(treeKey(flat, 0, "ArrowDown")).toEqual({ focus: 1 });
    expect(treeKey(flat, 0, "ArrowUp")).toBeNull();
    expect(treeKey(flat, web, "ArrowRight")).toEqual({ expand: `${HOME}/w/acme/web` });
    expect(treeKey(flat, 0, "ArrowRight")).toEqual({ focus: 1 }); // open: into the first child
    expect(treeKey(flat, 0, "ArrowLeft")).toEqual({ collapse: HOME });
    expect(treeKey(flat, web, "ArrowLeft")).toEqual({ focus: flat.findIndex((r) => r.node.id === `${HOME}/w/acme`) });
    expect([treeKey(flat, 1, " "), treeKey(flat, 1, "Enter"), treeKey(flat, 1, "x")]).toEqual([{ select: true }, { open: true }, null]);
  });
});

test("projects mode round-trips through the URL with defaults left out", () => {
  expect(parseProjectsMode(new URLSearchParams())).toEqual({ view: "grid", temp: false, hidden: false, open: null });
  expect(parseProjectsMode(new URLSearchParams("view=list&temp=1&hidden=1&open=~/w/a"))).toEqual({ view: "list", temp: true, hidden: true, open: "~/w/a" });
  expect(parseProjectsMode(new URLSearchParams("view=tree")).view).toBe("tree");
  expect(parseProjectsMode(new URLSearchParams("view=bogus")).view).toBe("grid");
  expect(projectsModeParams({ view: "grid", temp: false, open: null })).toEqual({ view: undefined, temp: undefined, open: undefined });
  expect(projectsModeParams({ view: "tree", hidden: true, open: "~/w/a" })).toEqual({ view: "tree", hidden: "1", open: "~/w/a" });
});

test("500 projects build and flatten fast", () => {
  const many = Array.from({ length: 500 }, (_, i) => row(`${HOME}/w/g${i % 25}/p${i}`, i));
  const t0 = performance.now();
  const flat = flattenTree(buildTree(many, COST, true), { base: "all", flips: [] }, false);
  expect(flat).toHaveLength(1 + 25 + 500);
  expect(performance.now() - t0).toBeLessThan(200);
});
