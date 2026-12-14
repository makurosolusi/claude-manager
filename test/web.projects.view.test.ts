import { expect, test } from "bun:test";
import type { ProjectInsight, ProjectRow } from "../src/server/dashboard.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { cacheHealth, PROJECTS_SPEC, projectTableOptions } from "../src/web/lib/projects.table.ts";
import { cardInsight, facesOf, foldWorktrees, isAside, managersByProject, projectLinks, projectName, projectsSummary, sumSeries, UNKNOWN_PROJECT } from "../src/web/lib/projects.view.ts";
import { runClientTable } from "../src/web/lib/table.client.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";

const NOW = Date.parse("2026-12-05T12:00:00Z"); // test-only clock
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
// test-only fixture: a project row with good cache use, active `min` minutes ago
const row = (path: string, cost: number, over: Partial<ProjectRow> = {}): ProjectRow => ({
  project: path, path_display: path, name: path.split("/").pop()!, parent: path.slice(0, path.lastIndexOf("/")), kind: "project", repo: null, hidden: false,
  sessions: 1, last_ts: ago(60), requests: 10, input: 10, output: 5, cache_read: 80, cache_write: 10, cost_usd: cost, unpriced: 0, ...over,
});
const mgr = (id: string, cwd: string, agent: string, status: ManagerRow["status"] = "working") => ({ id, cwd, agent, status }) as ManagerRow;

const ins = (project: string, spark: number[], prev: number | null, agents: string[] = []): ProjectInsight => ({ project, spark, agents, prev_cost_usd: prev });

test("worktrees fold under the listed project of their repo; a worktree whose repo is not listed gets a made-up \"not opened\" parent, never a lone card", () => {
  const web = row("~/w/web", 5);
  const wt1 = row("~/w/web/.claude/worktrees/a", 1, { kind: "worktree", repo: "~/w/web" });
  const wt2 = row("~/w/web/.git/worktrees/b", 1, { kind: "worktree", repo: "~/w/web" });
  const orphan = row("~/w/gone/.claude/worktrees/c", 1, { kind: "worktree", repo: "~/w/gone" });
  const cards = foldWorktrees([wt1, web, orphan, wt2]);
  expect(cards.map((c) => [c.row.project, c.worktrees.map((w) => w.name)])).toEqual([["~/w/web", ["a", "b"]], ["~/w/gone", ["c"]]]);
  const made = cards[1]!.row;
  expect(made).toMatchObject({ synthetic: true, name: "gone", kind: "project", cost_usd: 0, path_display: "~/w/gone" });
  expect(cards[1]!.total.cost_usd).toBe(1); // its worktrees' usage rolls up
  expect(cards[0]!.row.synthetic).toBeUndefined();
});

test("a card rolls its worktrees into cost, sessions and activity, and sorts by that total without double counting", () => {
  const web = row("~/w/web", 5, { last_ts: ago(60) });
  const wt = row("~/w/web/.claude/worktrees/a", 4, { kind: "worktree", repo: "~/w/web", last_ts: ago(1), sessions: 2 });
  const api = row("~/w/api", 7);
  const cost = (r: ProjectRow) => r.cost_usd;
  const cards = foldWorktrees([api, web, wt], cost, "desc");
  expect(cards.map((c) => [c.row.name, c.total.cost_usd, c.total.sessions])).toEqual([["web", 9, 3], ["api", 7, 1]]);
  expect(cards[0]!.total.last_ts).toBe(ago(1)); // the worktree's live session makes the card live
  expect(cards[0]!.row.cost_usd).toBe(5); // the row itself is untouched
  const cardSum = cards.reduce((a, c) => a + c.total.cost_usd, 0);
  expect(cardSum).toBe([api, web, wt].reduce((a, r) => a + r.cost_usd, 0));
  expect(foldWorktrees([web, wt, api], cost, "asc").map((c) => c.row.name)).toEqual(["api", "web"]);
  const merged = cardInsight(cards[0]!, new Map([[web.project, ins(web.project, [1, 2], 0, ["manager"])], [wt.project, ins(wt.project, [0, 3], 0, ["coder", "manager"])]]));
  expect(merged).toEqual({ spark: [1, 5], agents: ["manager", "coder"] });
  expect(cardInsight(cards[0]!, undefined)).toBeUndefined();
});

test("sumSeries adds series point by point", () => {
  expect(sumSeries([[1, 2, 3], [10, 20], []])).toEqual([11, 22, 3]);
  expect(sumSeries([])).toEqual([]);
});

test("projectsSummary is over the listed rows; change and sparkline wait for insights", () => {
  const rows = [row("~/a", 6, { last_ts: ago(1) }), row("~/b", 2), row("~/c", 0)];
  const loading = projectsSummary(rows, undefined, NOW);
  expect(loading).toMatchObject({ live: 1, cost: 8, topShare: 0.75, prev: undefined, delta: undefined, spark: undefined });
  expect(loading.top?.project).toBe("~/a");
  expect(loading.cache).toBeCloseTo(0.8);
  const m = new Map([["~/a", ins("~/a", [0, 6], 3)], ["~/b", ins("~/b", [2, 0], 1)], ["~/c", ins("~/c", [], 0)]]);
  expect(projectsSummary(rows, m, NOW)).toMatchObject({ cost: 8, prev: 4, delta: 100, isNew: false, spark: [2, 6] });
  const fresh = new Map([["~/a", ins("~/a", [], 0)], ["~/b", ins("~/b", [], 0)], ["~/c", ins("~/c", [], 0)]]);
  expect(projectsSummary(rows, fresh, NOW)).toMatchObject({ isNew: true, delta: null });
  const allTime = new Map([["~/a", ins("~/a", [], null)], ["~/b", ins("~/b", [], 0)], ["~/c", ins("~/c", [], 0)]]);
  expect(projectsSummary(rows, allTime, NOW)).toMatchObject({ prev: null, delta: null });
  expect(projectsSummary([], undefined, NOW)).toMatchObject({ top: null, topShare: 0 });
});

test("faces put running managers first, drop repeats and exited managers, and cap the count", () => {
  const by = managersByProject([mgr("m1", "~/a", "manager"), mgr("m2", "~/a", "lead", "exited"), mgr("m3", "~/b", "manager")]);
  expect(by.get("~/a")!.map((m) => m.id)).toEqual(["m1"]);
  const faces = facesOf(["coder", "manager", "reviewer", "tester", "extra"], by.get("~/a"));
  expect(faces).toEqual([{ name: "manager", manager: true }, { name: "coder", manager: false }, { name: "reviewer", manager: false }, { name: "tester", manager: false }]);
});

test("project links open the running manager's chat, else start one; memory uses the brain key", () => {
  const live = projectLinks("~/a", [mgr("m1", "~/a", "manager")], "7d", "abc");
  expect(live.chat).toBe("#/workspace?root=%7E%2Fa&chat=m1");
  expect(live.memory).toBe("#/memory/abc");
  expect(live.sessions).toBe("#/sessions?project=%7E%2Fa&range=7d");
  const idle = projectLinks("~/a");
  expect(idle.chat).toBe("#/workspace?root=%7E%2Fa"); // no forced agent: the saved pick or the project default decides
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

test("sessions without a folder get a plain name", () => {
  expect(projectName(row(UNKNOWN_PROJECT, 1, { name: UNKNOWN_PROJECT, kind: "other" }))).toBe("No project folder");
  expect(projectName(row("~", 1, { kind: "home" }))).toBe("Home directory");
  expect(projectName(row("~/w/api", 1))).toBe("api");
});

test("temp and removed folders are one aside group, kept out of the main list", () => {
  expect(isAside(row("/tmp/x", 0, { kind: "temp" }))).toBe(true);
  expect(isAside(row("~/gone", 0, { kind: "missing" }))).toBe(true);
  expect(isAside(row("~/a", 0))).toBe(false);
  expect(isAside(row("~/w", 0, { kind: "worktree", repo: "~/a" }))).toBe(false);
});
