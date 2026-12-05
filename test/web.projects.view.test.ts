import { expect, test } from "bun:test";
import type { ProjectRow } from "../src/server/dashboard.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { cacheHealth, PROJECTS_SPEC, projectTableOptions } from "../src/web/lib/projects.table.ts";
import { facesOf, foldWorktrees, managersByProject, projectLinks, projectsSummary, sumSeries } from "../src/web/lib/projects.view.ts";
import { runClientTable } from "../src/web/lib/table.client.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";

const NOW = Date.parse("2026-12-05T12:00:00Z"); // test-only clock
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
// test-only fixture: a project row with good cache use, active `min` minutes ago
const row = (path: string, cost: number, over: Partial<ProjectRow> = {}): ProjectRow => ({
  project: path, path_display: path, name: path.split("/").pop()!, parent: path.slice(0, path.lastIndexOf("/")), kind: "project", repo: null, hidden: false,
  sessions: 1, last_ts: ago(60), requests: 10, input: 10, output: 5, cache_read: 80, cache_write: 10, cost_usd: cost, unpriced: 0, spark: [0, cost], agents: [], ...over,
});
const mgr = (id: string, cwd: string, agent: string, status: ManagerRow["status"] = "working") => ({ id, cwd, agent, status }) as ManagerRow;

test("worktrees fold under the listed project of their repo; an orphan worktree keeps its own card", () => {
  const web = row("~/w/web", 5);
  const wt1 = row("~/w/web/.claude/worktrees/a", 1, { kind: "worktree", repo: "~/w/web" });
  const wt2 = row("~/w/web/.git/worktrees/b", 1, { kind: "worktree", repo: "~/w/web" });
  const orphan = row("~/w/gone/.claude/worktrees/c", 1, { kind: "worktree", repo: "~/w/gone" });
  const cards = foldWorktrees([wt1, web, orphan, wt2]);
  expect(cards.map((c) => [c.row.project, c.worktrees.map((w) => w.name)])).toEqual([["~/w/web", ["a", "b"]], [orphan.project, []]]);
});

test("sumSeries adds series point by point", () => {
  expect(sumSeries([[1, 2, 3], [10, 20], []])).toEqual([11, 22, 3]);
  expect(sumSeries([])).toEqual([]);
});

test("projectsSummary counts live projects, keeps the server spend and its delta, and names the top project", () => {
  const rows = [row("~/a", 6, { last_ts: ago(1) }), row("~/b", 2), row("~/c", 0)];
  const s = projectsSummary(rows, { cost_usd: 10, prev_cost_usd: 5 }, NOW);
  expect(s).toMatchObject({ live: 1, cost: 10, prev: 5, delta: 100, isNew: false, topShare: 0.75 });
  expect(s.top?.project).toBe("~/a");
  expect(s.spark).toEqual([0, 8]);
  expect(s.cache).toBeCloseTo(0.8);
  expect(projectsSummary(rows, { cost_usd: 3, prev_cost_usd: 0 }, NOW)).toMatchObject({ isNew: true, delta: null });
  expect(projectsSummary([], { cost_usd: 0, prev_cost_usd: null }, NOW)).toMatchObject({ top: null, topShare: 0, delta: null });
});

test("faces put running managers first, drop repeats and exited managers, and cap the count", () => {
  const by = managersByProject([mgr("m1", "~/a", "manager"), mgr("m2", "~/a", "lead", "exited"), mgr("m3", "~/b", "manager")]);
  expect(by.get("~/a")!.map((m) => m.id)).toEqual(["m1"]);
  const faces = facesOf({ agents: ["coder", "manager", "reviewer", "tester", "extra"] }, by.get("~/a"));
  expect(faces).toEqual([{ name: "manager", manager: true }, { name: "coder", manager: false }, { name: "reviewer", manager: false }, { name: "tester", manager: false }]);
});

test("project links open the running manager's chat, else start one; memory uses the brain key", () => {
  const live = projectLinks("~/a", [mgr("m1", "~/a", "manager")], "7d", "abc");
  expect(live.chat).toBe("#/workspace?root=%7E%2Fa&chat=m1");
  expect(live.memory).toBe("#/memory/abc");
  expect(live.sessions).toBe("#/sessions?project=%7E%2Fa&range=7d");
  const idle = projectLinks("~/a");
  expect(idle.chat).toBe("#/workspace?root=%7E%2Fa&agent=manager");
  expect(idle.memory).toBe("#/memory");
});

test("the cache facet filters by health from the URL", () => {
  const poor = row("~/p", 1, { cache_read: 10, input: 80 });
  const rows = [row("~/g", 1), poor];
  expect([cacheHealth(rows[0]!), cacheHealth(poor)]).toEqual(["good", "poor"]);
  const r = runClientTable(rows, parseTableQuery(new URLSearchParams("cache=poor&cache=bogus"), PROJECTS_SPEC), projectTableOptions(NOW));
  expect(r.filtered.map((x) => x.project)).toEqual(["~/p"]);
  expect(r.counts.cache!.get("good")).toBe(1);
});
