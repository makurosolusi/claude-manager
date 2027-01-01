import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const ADDED = ["requests_agent_cost", "requests_context", "requests_main_cost", "requests_session_cost", "requests_sums", "tool_calls_use"];
const OLD = {
  tool_calls_name: "tool_calls(name)",
  requests_session: "requests(session_id, ts)",
  requests_agent: "requests(agent_id)",
  requests_main: "requests(session_id, ts, message_id) WHERE agent_id IS NULL",
};
const indexes = (db: Database) => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
const pragma = (db: Database, name: "user_version" | "schema_version") => (db.query(`PRAGMA ${name}`).get() as Record<string, number>)[name];
const rows = (db: Database) => [db.query("SELECT * FROM requests ORDER BY message_id").all(), db.query("SELECT * FROM tool_calls").all()];

function expectIndexed(db: Database) {
  expect(indexes(db)).toEqual(expect.arrayContaining(ADDED));
  for (const name of Object.keys(OLD)) expect(indexes(db)).not.toContain(name);
  expect(pragma(db, "user_version")).toBe(9);
}

test("a v9 file with only the old indexes gets the new ones with every row unchanged, and is then left alone", () => {
  const path = join(ctx.app, "data.db");
  const d = openDb(path);
  for (const name of ADDED) d.run(`DROP INDEX ${name}`);
  for (const [name, on] of Object.entries(OLD)) d.run(`CREATE INDEX ${name} ON ${on}`);
  d.run(`INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
    VALUES ('m1', 's1', NULL, '2026-12-01T00:00:00Z', 'x', 1, 2, 3, 4, 5, 0, 0, 0.5, 'v', 0), ('m2', 's1', 'a1', '2026-12-01T00:00:01Z', 'x', 1, 0, 0, 0, 1, 0, 0, NULL, 'v', 1)`);
  d.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('t1', 'm1', 's1', '2026-12-01T00:00:00Z', 'Bash')");
  const before = rows(d);
  d.close();

  const up = openDb(path);
  expectIndexed(up);
  expect(rows(up)).toEqual(before);
  const schema = pragma(up, "schema_version");
  const again = openDb(path);
  expect(pragma(again, "schema_version")).toBe(schema);
  expect(rows(again)).toEqual(before);
  again.close();
  up.close();
});

test("one old index left beside the new ones is dropped", () => {
  const path = join(ctx.app, "left.db");
  for (const [name, on] of Object.entries(OLD)) {
    const d = openDb(path);
    d.run(`CREATE INDEX ${name} ON ${on}`);
    d.close();
    const again = openDb(path);
    expectIndexed(again);
    again.close();
  }
});

test("a new file has the indexes", () => {
  const db = openDb(join(ctx.app, "new.db"));
  expectIndexed(db);
  db.close();
});

test("a missing index is made again", () => {
  const path = join(ctx.app, "half.db");
  for (const name of ADDED) {
    const d = openDb(path);
    d.run(`DROP INDEX ${name}`);
    d.close();
    const again = openDb(path);
    expectIndexed(again);
    again.close();
  }
});

test("an upgraded file opens at once while others hold a read and the write lock", () => {
  const path = join(ctx.app, "busy.db");
  const reader = openDb(path);
  const writer = openDb(path);
  reader.run("BEGIN");
  reader.query("SELECT COUNT(*) FROM requests").get();
  // Taking the write lock in openDb would now wait out busy_timeout and throw.
  writer.run("BEGIN IMMEDIATE");
  const started = performance.now();
  const third = openDb(path);
  expect(performance.now() - started).toBeLessThan(1000);
  expectIndexed(third);
  third.close();
  writer.run("ROLLBACK");
  reader.run("ROLLBACK");
  writer.close();
  reader.close();
});
