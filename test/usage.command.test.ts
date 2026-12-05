import type { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { runUsage } from "../src/commands/usage.command.ts";
import { usageReport, type UsageReport } from "../src/control/usage.report.ts";
import { projectsPage, rolesPage, sessionById } from "../src/db/dashboard.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { totals, usageBy } from "../src/db/stats.repository.ts";
import { overview } from "../src/server/dashboard.api.ts";
import { seedUsage } from "./control.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const ALL = { since: "1970-01-01T00:00:00.000Z" };
const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const noSync = (async () => ({})) as never; // test-only: the seeded rows have no transcripts
const TOTAL = { page: 1, pageSize: 100 };
let db: Database;
beforeEach(() => {
  db = openDb();
  seedUsage(db, [
    { session: "s-one", cwd: resolve("/w/app"), cost: 5, model: "claude-opus-5-5" },
    { session: "s-one", cwd: resolve("/w/app"), cost: 2, agent: "coder", tokens: 100 },
    { session: "s-two", cwd: resolve("/w/app/.claude/worktrees/x"), cost: 3, ts: ago(3) },
    { session: "s-three", cwd: resolve("/w/app-other"), cost: 50 },
    { session: "t-four", cwd: resolve("/w/app"), cost: 9, ts: ago(60) },
  ]);
});
afterEach(() => db.close());

const report = (q: Parameters<typeof usageReport>[1]) => usageReport(db, q, { now: NOW, sync: noSync });
const same = (r: UsageReport, t: ReturnType<typeof totals>) => expect(r.total).toEqual(t);

test("totals equal the dashboard's: overview, projects, sessions, roles and models", async () => {
  same(await report({ allProjects: true, since: "all".length ? "1970-01-01" : "" }), overview(db, ALL).total);
  const app = await report({ project: resolve("/w/app"), since: "1970-01-01" });
  same(app, overview(db, { ...ALL, projects: [resolve("/w/app"), resolve("/w/app/.claude/worktrees/x")] }).total);
  for (const p of projectsPage(db, ALL, TOTAL).items) {
    const r = await report({ project: p.project, since: "1970-01-01" });
    const own = r.projects!.reduce((n, cwd) => n + projectsPage(db, { ...ALL, projects: [cwd] }, TOTAL).items[0]!.cost_usd, 0);
    expect([p.project, r.total.cost_usd]).toEqual([p.project, own]);
  }
  const s = sessionById(db, "s-one")!;
  expect((await report({ session: "s-one", since: "1970-01-01" })).total).toMatchObject({ requests: s.requests, input: s.input, output: s.output, cache_read: s.cache_read, cache_write: s.cache_write, cost_usd: s.cost_usd });
  const coder = rolesPage(db, ALL, TOTAL).items.filter((r) => r.role === "coder");
  expect((await report({ allProjects: true, agent: "coder", since: "1970-01-01" })).total).toMatchObject({ requests: 1, cost_usd: coder[0]!.cost_usd, input: 100 });
  const opus = usageBy(db, "model", ALL, 10).find((m) => m.key === "claude-opus-5-5")!;
  expect((await report({ allProjects: true, model: "claude-opus-5-5", since: "1970-01-01" })).total.cost_usd).toBe(opus.cost_usd);
});

test("a folder counts everything under it, and never a sibling with the same prefix", async () => {
  const r = await report({ project: resolve("/w/app") });
  expect(r.projects!.sort()).toEqual([resolve("/w/app"), resolve("/w/app/.claude/worktrees/x")]);
  expect(r.total).toMatchObject({ requests: 3, cost_usd: 10, sessions: 2 });
  expect((await report({ project: resolve("/w/none") })).total.requests).toBe(0); // an unknown folder is zero, not everything
});

test("--since today starts at local midnight; 7d and a date work; a bad one is a usage error", async () => {
  expect((await report({ allProjects: true, since: "today" })).scope.since).toBe(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate()).toISOString());
  expect((await report({ project: resolve("/w/app"), since: "7d" })).total.requests).toBe(3);
  expect((await report({ project: resolve("/w/app"), since: "2020-01-01" })).total.requests).toBe(4);
  expect(report({ since: "soon" })).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("Usage: claude-manager usage") });
  expect(report({ by: "color" })).rejects.toMatchObject({ exitCode: 2 });
});

test("every --by sums to the total, and the top consumers are the most expensive", async () => {
  for (const by of ["project", "agent", "model", "day", "session"]) {
    const r = await report({ allProjects: true, by, since: "1970-01-01" });
    expect([by, r.rows.reduce((n, x) => n + x.cost_usd, 0)]).toEqual([by, r.total.cost_usd]);
  }
  const r = await report({ allProjects: true });
  expect([r.top.session![0]!.key, r.top.project![0]!.key]).toEqual(["s-three", resolve("/w/app-other")]);
  expect(r.top.agent!.map((x) => x.key)).toContain("coder");
});

test("it says it is an estimate and how fresh; a failed import still answers and says so", async () => {
  const ok = await report({ project: resolve("/w/app") });
  expect([ok.estimate, ok.freshness.syncError]).toEqual([expect.stringContaining("not your bill"), null]);
  expect(ok.freshness.lastRequestAt).not.toBeNull();
  const old = await usageReport(db, { project: resolve("/w/app") }, { now: NOW, sync: (async () => { throw new Error("disk full"); }) as never });
  expect([old.total.requests, old.freshness]).toEqual([3, { syncedAt: null, lastRequestAt: ok.freshness.lastRequestAt, syncError: "disk full" }]);
});

test("a session by a unique start of its id; an ambiguous or unknown one is refused with the command to look", async () => {
  expect((await report({ session: "s-on" })).scope.session).toBe("s-one");
  expect(report({ session: "s-" })).rejects.toThrow("more than one session");
  expect(report({ session: "zzz" })).rejects.toThrow("claude-manager sessions list");
});

test("the command: text, stable json, and json errors, without a dashboard", async () => {
  const out: string[] = [];
  expect(await runUsage(["--project", resolve("/w/app"), "--by", "agent"], { out: (t) => out.push(t) })).toBe(0);
  expect(out[0]).toContain("cache read");
  expect(out[0]).toContain("top session: s-one");
  out.length = 0;
  expect(await runUsage(["--all-projects", "--json"], { out: (t) => out.push(t) })).toBe(0);
  expect(Object.keys(JSON.parse(out[0]!))).toEqual(["ok", "scope", "projects", "total", "by", "rows", "top", "estimate", "freshness"]);
  out.length = 0;
  expect(await runUsage(["--by", "x", "--json"], { out: (t) => out.push(t) })).toBe(2);
  expect(JSON.parse(out[0]!)).toMatchObject({ ok: false });
});

test("without options it is the current project", async () => {
  expect((await usageReport(db, {}, { now: NOW, sync: noSync, cwd: resolve("/w/app") })).scope.project).toBe(resolve("/w/app"));
});
