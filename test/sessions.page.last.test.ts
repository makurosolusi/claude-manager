import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { sessionsPage, type SessionFilter } from "../src/db/sessions.repository.ts";
import { useTempHome } from "./test.home.ts";

// test-only: synthetic sessions inserted straight into a temp DB; never real logs.
const ctx = useTempHome();
const MIN = 60_000;
const NOW = Date.parse("2026-11-29T12:00:00Z");
const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"];
let db: Database;

beforeEach(() => {
  db = openDb(join(ctx.app, "data.db"));
  let n = 0;
  for (let i = 0; i < 40; i++) {
    // Pairs share a last_ts, so the id tie-break is exercised; every 7th session has no requests.
    const ts = new Date(NOW - Math.floor(i / 2) * 30 * MIN).toISOString();
    const archived = i % 5 === 0 ? ts : null;
    db.run("INSERT INTO sessions (id, project_cwd, title, last_ts, first_ts, archived_at) VALUES (?, ?, ?, ?, ?, ?)", [`s${String(i).padStart(2, "0")}`, `/p/${i % 3}`, `t${i}`, ts, ts, archived]);
    for (let k = 0; i % 7 !== 0 && k < 1 + (i % 4); k++) {
      db.run(
        `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
         VALUES (?, ?, NULL, ?, ?, 100, 0, 0, 0, 10, 0, 0, ?, 'v', 0)`,
        [`m${++n}`, `s${String(i).padStart(2, "0")}`, ts, MODELS[(i + k) % 3]!, k % 3 === 0 ? null : 0.1 * (k + 1)],
      );
    }
  }
});
afterEach(() => db.close());

/** The pre-v1.0.0 answer: every session aggregated through the generic path (sort=cost), then ordered by last_ts, id. */
function reference(f: SessionFilter, q: string | undefined, dir: "asc" | "desc", page: number, pageSize: number) {
  const all = sessionsPage(db, f, { page: 1, pageSize: 1000 }, { sort: "cost", dir: "desc", q }, NOW);
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const items = [...all.items].sort((a, b) => cmp(a.last_ts!, b.last_ts!) * (dir === "desc" ? -1 : 1) || cmp(a.id, b.id));
  return { ...all, page, pageSize, items: items.slice((page - 1) * pageSize, page * pageSize) };
}

const FILTERS: [string, SessionFilter, string | undefined][] = [
  ["all", { since: "1970-01-01T00:00:00.000Z" }, undefined],
  ["window + projects", { since: new Date(NOW - 6 * 60 * MIN).toISOString(), projects: ["/p/1", "/p/2"] }, undefined],
  ["archived only + empty", { since: "1970-01-01T00:00:00.000Z", archived: "only", archiveEmpty: true }, undefined],
  ["excluded archive + family + q", { since: "1970-01-01T00:00:00.000Z", archived: "exclude", families: ["opus", "haiku"] }, "t1"],
];

test("sort=last pages match the full-aggregate query for every filter, direction and page", () => {
  for (const [name, f, q] of FILTERS)
    for (const dir of ["desc", "asc"] as const)
      for (const page of [1, 2, 3]) {
        const got = sessionsPage(db, f, { page, pageSize: 7 }, { sort: "last", dir, q }, NOW);
        expect({ name, dir, page, got }).toEqual({ name, dir, page, got: reference(f, q, dir, page, 7) });
      }
});

test("the fixture is not trivial: pages are full and rows carry aggregates", () => {
  const p = sessionsPage(db, { since: "1970-01-01T00:00:00.000Z" }, { page: 1, pageSize: 7 }, { sort: "last", dir: "desc" }, NOW);
  expect(p.total).toBe(40);
  expect(p.items).toHaveLength(7);
  expect(p.items.some((r) => r.requests > 1 && r.cost_usd > 0)).toBe(true);
});
