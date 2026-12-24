import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDb, SCHEMA_VERSION } from "../src/db/db.schema.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

test("migration 9 adds tool_calls.detail and failed, and marks only the last 30 days of files for re-reading", () => {
  const path = join(ctx.app, "data.db");
  const d = openDb(path);
  // Back to a v8 DB holding one call and two files.
  d.run("ALTER TABLE tool_calls DROP COLUMN detail");
  d.run("ALTER TABLE tool_calls DROP COLUMN failed");
  d.run("PRAGMA user_version = 8");
  d.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('t1', 'm1', 's1', '2026-12-01T00:00:00Z', 'Bash')");
  const add = d.query("INSERT INTO files (path, size, mtime_ms, ino, offset) VALUES (?, 1, ?, 7, 1)");
  add.run("new", Date.now() - 86_400_000);
  add.run("old", Date.now() - 31 * 86_400_000);
  d.close();
  for (let i = 0; i < 2; i++) {
    const again = openDb(path);
    expect(again.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(again.query("SELECT detail, failed FROM tool_calls").get()).toEqual({ detail: null, failed: null });
    expect(again.query("SELECT path, ino FROM files ORDER BY path").all()).toEqual([{ path: "new", ino: -1 }, { path: "old", ino: 7 }]);
    again.close();
  }
  // Re-running the step on a DB that has the columns is harmless.
  const re = openDb(path);
  re.run("PRAGMA user_version = 8");
  re.close();
  const last = openDb(path);
  expect(last.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
  last.close();
});
