import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { AGENTS_PER_PROJECT, projectAgents, projectSparks, SPARK_BUCKETS } from "../src/db/projects.insight.repository.ts";
import { projectsResponse } from "../src/server/projects.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-05T12:00:00Z"); // test-only clock
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
let db: Database;
let n = 0;

function req(session: string, msAgo: number, cost: number, agentId: string | null = null) {
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, ?, ?, 'claude-sonnet-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'test', 0)`,
    [`m${n++}`, session, agentId, iso(msAgo), cost],
  );
}

beforeEach(() => {
  db = openDb();
  db.run("INSERT INTO sessions (id, project_cwd, main_agent) VALUES ('a1', '/w/a', 'manager'), ('a2', '/w/a', NULL), ('b1', '/w/b', 'coder')");
  db.run("INSERT INTO agents (id, session_id, agent_type) VALUES ('sub1', 'a2', 'reviewer')");
  req("a1", 1000, 1); // newest slice
  req("a1", 1000, 2);
  req("a2", 29 * DAY, 4, "sub1"); // oldest slice of a 30-day window
  req("a2", 2 * DAY, 8);
  req("b1", 15 * DAY, 16);
  req("b1", 40 * DAY, 32); // the window before: counts only as prev
});
afterEach(() => db.close());

const f = { since: iso(30 * DAY) };

test("projectSparks buckets cost per project across the window, one series per asked project", () => {
  const s = projectSparks(db, f, ["/w/a", "/w/b", "/w/none"], f.since, iso(0));
  const a = s.get("/w/a")!;
  expect(a).toHaveLength(SPARK_BUCKETS);
  expect(a[0]).toBe(4); // 29 days ago: first 1.25-day slice
  expect(a[22]).toBe(8); // 2 days ago
  expect(a[23]).toBe(3); // just now
  expect(a.reduce((x, y) => x + y, 0)).toBe(15);
  expect(s.get("/w/b")!.reduce((x, y) => x + y, 0)).toBe(16); // the 40-day-old request is outside the window
  expect(s.get("/w/none")!.every((v) => v === 0)).toBe(true);
  expect(projectSparks(db, f, [], f.since, iso(0)).size).toBe(0);
});

test("projectAgents names main agents and subagent types, most requests first, capped", () => {
  const a = projectAgents(db, f, ["/w/a", "/w/b"]);
  expect(a.get("/w/a")).toEqual(["manager", "reviewer"]); // a2's main thread has no agent name
  expect(a.get("/w/b")).toEqual(["coder"]);
  expect(AGENTS_PER_PROJECT).toBeGreaterThan(0);
});

test("GET /api/projects adds spark, agents, spark_since and the period with its previous window", () => {
  const r = projectsResponse(db, new URL(`http://127.0.0.1/api/projects?since=${encodeURIComponent(f.since)}`), NOW);
  const byKey = Object.fromEntries(r.items.map((i) => [i.project, i]));
  expect(byKey["/w/a"]!.agents).toEqual(["manager", "reviewer"]);
  expect(byKey["/w/a"]!.spark).toHaveLength(SPARK_BUCKETS);
  expect(byKey["/w/a"]!.spark.reduce((x, y) => x + y, 0)).toBe(15);
  expect(r.spark_since).toBe(f.since);
  expect(r.period).toEqual({ cost_usd: 31, prev_cost_usd: 32 });
});

test("all time starts the sparkline at the oldest request and has no previous period", () => {
  const r = projectsResponse(db, new URL("http://127.0.0.1/api/projects?since=1970-01-01T00:00:00.000Z"), NOW);
  expect(r.spark_since).toBe(iso(40 * DAY));
  expect(r.period).toEqual({ cost_usd: 63, prev_cost_usd: null });
});
