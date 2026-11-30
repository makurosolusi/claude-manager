import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";

/** test-only: a database that knows one project, whose folder exists. */
export function knownProjectsDb(home: string) {
  const cwd = join(home, "code", "shop");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  const db = openDb();
  db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('s-shop', ?, ?)", [cwd, new Date().toISOString()]);
  return { db, cwd };
}
