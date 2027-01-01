import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectsPage, rolesPage } from "../src/db/dashboard.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { projectCosts, projectSparks, SPARK_BUCKETS } from "../src/db/projects.insight.repository.ts";
import { filterParams, FROM, GROUP_BY, KEY, REROUTED_SQL, type StatsFilter } from "../src/db/spend.keys.ts";
import { costByDayModel, totals, usageBy } from "../src/db/stats.repository.ts";
import { removeTempDir } from "./test.home.ts";

// The answers from grouped sums must be those of one plain question per request, asked here over odd rows.
const dir = mkdtempSync(join(tmpdir(), "cm-spend-"));
const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const HALF_HOUR = 1_800_000;
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
/** Enough requests that a long window reads the whole index and a short one does not. */
const REQUESTS = 7000;
const ALL = { since: ago(99) };
let db: Database;

beforeAll(() => {
  db = openDb(join(dir, "spend.db"));
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T>(xs: readonly T[]) => xs[rnd(xs.length)]!;
  db.transaction(() => {
    for (let i = 0; i < 12; i++) db.run("INSERT INTO sessions (id, project_cwd, main_agent) VALUES (?, ?, ?)", [`s${i}`, [null, "/w/a", "/w/a/b", "/w/a_b"][i % 4]!, [null, "boss"][i % 2]!]);
    for (let i = 0; i < 12; i++) db.run("INSERT INTO agents (id, session_id, agent_type) VALUES (?, ?, ?)", [`a${i}`, `s${i}`, [null, "coder"][i % 2]!]);
    // s12 and a12 have no row of their own; s11 is never picked and has no requests. Times fall on half hours, so on the edges of days.
    for (let i = 0; i < REQUESTS; i++) {
      const model = pick(["claude-opus-4-1", "claude-sonnet-4"]);
      db.run(`INSERT INTO requests (message_id, session_id, agent_id, ts, model, requested_model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 2, 3, 4, 0, 0, ?, 'v', 0)`,
      [`m${i}`, `s${pick([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12])}`, pick([null, null, `a${rnd(13)}`]), new Date(NOW - rnd(40 * 48) * HALF_HOUR).toISOString(), model, pick([null, `${model}[1m]`, "claude-opus-4-1"]), rnd(99), pick([null, rnd(40) / 4])]);
    }
  })();
});
afterAll(() => {
  db.close();
  removeTempDir(dir);
});

const WHERE = `r.ts >= $since AND ($until IS NULL OR r.ts < $until) AND ($project IS NULL OR instr(s.project_cwd, $project) > 0)
  AND ($projects IS NULL OR s.project_cwd IN (SELECT value FROM json_each($projects)))
  AND ($session IS NULL OR r.session_id = $session) AND ($model IS NULL OR r.model = $model) AND ($role IS NULL OR ${KEY.role} = $role)`;
const SUMS = `COUNT(*) AS requests, COALESCE(SUM(r.input), 0) AS input, COALESCE(SUM(r.cache_5m + r.cache_1h), 0) AS cache_write, COALESCE(SUM(r.cache_read), 0) AS cache_read,
  COALESCE(SUM(r.output), 0) AS output, COALESCE(SUM(r.cost_usd), 0) AS cost_usd, COALESCE(SUM(r.cost_usd IS NULL), 0) AS unpriced`;
const REROUTED = `COALESCE(SUM(${REROUTED_SQL}), 0) AS rerouted`;
const plain = (f: StatsFilter, columns: string, end = "") => db.query(`SELECT ${columns} ${FROM} WHERE ${WHERE} ${end}`).all(filterParams(f)) as Record<string, unknown>[];

const FILTERS: StatsFilter[] = [
  ALL, { since: ago(1) }, { since: ago(3), until: ago(2) }, { since: ago(30), until: ago(4) }, { since: ago(-1) },
  { ...ALL, project: "/a" }, { ...ALL, projects: ["/w/a", "/w/a_b"] }, { ...ALL, projects: ["/none"] },
  { ...ALL, session: "s3" }, { ...ALL, session: "s12" }, { ...ALL, session: "s11" }, { ...ALL, model: "claude-sonnet-4" },
  { ...ALL, role: "main" }, { ...ALL, role: "subagent" }, { since: ago(20), role: "coder", model: "claude-opus-4-1", projects: ["/w/a/b"] },
];

test("totals and every breakdown are those of the single requests", () => {
  for (const f of FILTERS) {
    expect(totals(db, f) as object).toEqual(plain(f, `${SUMS}, COUNT(DISTINCT r.session_id) AS sessions, ${REROUTED}`)[0]!);
    for (const by of GROUP_BY) {
      const order = by === "day" ? "key DESC" : "cost_usd DESC, requests DESC, key";
      expect(usageBy(db, by, f, 9) as object[]).toEqual(plain(f, `${KEY[by]} AS key, ${SUMS}`, `GROUP BY key ORDER BY ${order} LIMIT 9`));
    }
  }
});

test("days hold exactly the requests of the computer's own day", () => {
  for (const f of FILTERS) {
    const rows = plain(f, `${KEY.day} AS day, r.model, COALESCE(SUM(r.cost_usd), 0) AS cost_usd, COUNT(*) AS requests`, "GROUP BY day, r.model ORDER BY day DESC, cost_usd DESC, r.model");
    expect(costByDayModel(db, f, 99) as object[]).toEqual(rows);
  }
});

test.skipIf(process.env.SPEND_ZONE === "1")("the same days in zones a half hour off, and over a clock change", () => {
  for (const TZ of ["Asia/Kolkata", "America/St_Johns", "Australia/Lord_Howe"]) {
    const run = Bun.spawnSync([process.execPath, "test", import.meta.path, "-t", "days hold exactly"], { env: { ...process.env, TZ, SPEND_ZONE: "1" } });
    expect(run.stderr.toString()).toContain("1 pass");
    expect(run.exitCode).toBe(0);
  }
});

test("pages of projects and roles, past the end too, with hidden projects in each mode", () => {
  for (const f of FILTERS) {
    const projects = plain(f, `${KEY.project} AS project, COUNT(DISTINCT r.session_id) AS sessions, MAX(r.ts) AS last_ts, ${SUMS}`, "GROUP BY project ORDER BY cost_usd DESC, requests DESC, project")
      .map((r) => ({ ...r, hidden: r.project === "/w/a" || r.project === "/w/a/b" }));
    const hidden = projects.filter((r) => r.hidden), shown = projects.filter((r) => !r.hidden);
    for (const [mode, rows] of [["include", projects], ["only", hidden], ["exclude", shown]] as const) {
      for (const page of [1, 2, 9]) {
        expect(projectsPage(db, f, { page, pageSize: 2 }, ["/w/a"], mode) as object).toEqual({ items: rows.slice(page * 2 - 2, page * 2), page, pageSize: 2, total: rows.length, hidden_count: hidden.length });
      }
    }
    const roles = plain(f, `${KEY.role} AS role, r.model, ${SUMS}, ${REROUTED}`, "GROUP BY role, r.model ORDER BY cost_usd DESC, requests DESC, role, r.model");
    for (const page of [1, 2, 9]) expect(rolesPage(db, f, { page, pageSize: 3 }) as object).toEqual({ items: roles.slice(page * 3 - 3, page * 3), page, pageSize: 3, total: roles.length });
  }
});

test("sparklines add up to the project's cost, each request in its own slice", () => {
  const f = { since: ago(10) };
  const list = ["/w/a", "(unknown)", "/none"];
  const sparks = projectSparks(db, f, list, f.since, ago(0));
  const costs = projectCosts(db, f, list);
  const buckets = plain(f, `${KEY.project} AS project, MIN(CAST((julianday(r.ts) - julianday($since)) * ${SPARK_BUCKETS} / 10 AS INTEGER), ${SPARK_BUCKETS - 1}) AS b, COALESCE(SUM(r.cost_usd), 0) AS cost`, "GROUP BY project, b");
  for (const project of list) {
    const want = new Array<number>(SPARK_BUCKETS).fill(0);
    for (const r of buckets) if (r.project === project) want[r.b as number] = r.cost as number;
    expect(sparks.get(project)).toEqual(want);
    expect(costs.get(project)).toBe(want.reduce((a, b) => a + b, 0));
  }
});

test("a long window is read from the index alone, in its own order", () => {
  const asked: string[] = [];
  const query = db.query.bind(db);
  db.query = ((sql: string) => { asked.push(sql); return query(sql); }) as typeof db.query;
  totals(db, ALL);
  db.query = query;
  const plan = db.query<{ detail: string }, ReturnType<typeof filterParams>>(`EXPLAIN QUERY PLAN ${asked.at(-1)!}`).all(filterParams(ALL)).map((r) => r.detail).join("\n");
  expect(plan).toContain("SCAN r USING COVERING INDEX requests_sums");
  expect(plan).not.toContain("TEMP B-TREE");
});
