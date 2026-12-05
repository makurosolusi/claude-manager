import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDb, SCHEMA_VERSION } from "../src/db/db.schema.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const version = (d: ReturnType<typeof openDb>) => d.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
const hasDetail = (d: ReturnType<typeof openDb>) => !!d.query("SELECT 1 FROM pragma_table_info('policy_decisions') WHERE name = 'detail'").get();

test("migration 7 adds policy_decisions.detail to a v6 DB, keeps its rows with NULL detail, and is idempotent", () => {
  const path = join(ctx.app, "data.db");
  const d = openDb(path);
  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(7); // later migrations append after this one
  // Back to a v6 DB holding a row from before the column.
  d.run("ALTER TABLE policy_decisions DROP COLUMN detail");
  d.run("PRAGMA user_version = 6");
  d.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, decision, rule) VALUES ('h1', '2026-12-01T00:00:00Z', 'releaser', 'Bash', 'notice', 'notice:delete')");
  expect(hasDetail(d)).toBe(false);
  d.close();
  for (let i = 0; i < 2; i++) {
    const again = openDb(path);
    expect(version(again)).toBe(SCHEMA_VERSION);
    expect(hasDetail(again)).toBe(true);
    expect(again.query<{ detail: string | null }, []>("SELECT detail FROM policy_decisions WHERE line_hash = 'h1'").get()).toEqual({ detail: null });
    again.close();
  }
  // The step checks for the column first: re-running it on a DB that has it is harmless.
  const re = openDb(path);
  re.run("PRAGMA user_version = 6");
  re.close();
  expect(version(openDb(path))).toBe(SCHEMA_VERSION);
});
