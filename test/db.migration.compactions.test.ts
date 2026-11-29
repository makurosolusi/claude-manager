import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDb, SCHEMA_VERSION } from "../src/db/db.schema.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const version = (d: ReturnType<typeof openDb>) => d.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
const plan = (d: ReturnType<typeof openDb>) =>
  d.query<{ detail: string }, []>("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM compactions WHERE session_id = 'x'").all().map((r) => r.detail).join("; ");

test("migration 6 indexes compactions by session, upgrades a v5 DB with its rows, and is idempotent", () => {
  const path = join(ctx.app, "data.db");
  const d = openDb(path);
  expect(version(d)).toBe(SCHEMA_VERSION);
  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(6); // later migrations append after this one
  // Back to a v5 DB holding a row.
  d.run("DROP INDEX compactions_session");
  d.run("PRAGMA user_version = 5");
  d.run("INSERT INTO compactions (uuid, session_id, ts) VALUES ('c1', 's1', '2026-11-29T00:00:00Z')");
  expect(plan(d)).toContain("SCAN compactions");
  d.close();
  for (let i = 0; i < 2; i++) {
    const again = openDb(path);
    expect(version(again)).toBe(SCHEMA_VERSION);
    expect(plan(again)).toContain("USING COVERING INDEX compactions_session");
    expect(again.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM compactions").get()!.n).toBe(1);
    again.close();
  }
  // IF NOT EXISTS: re-running the step on a DB that already has the index is harmless.
  const re = openDb(path);
  re.run("PRAGMA user_version = 5");
  re.close();
  expect(version(openDb(path))).toBe(SCHEMA_VERSION);
});
