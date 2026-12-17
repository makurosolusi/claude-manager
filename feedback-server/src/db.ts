import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { migrateToV4 } from "./db.migrate.v4.ts";
import { migrateToV5 } from "./db.migrate.v5.ts";
import { migrateToV6 } from "./db.migrate.v6.ts";
import { migrateToV7 } from "./db.migrate.v7.ts";

/** Wait this long for a write lock instead of failing at once (several requests write to one file). */
const BUSY_TIMEOUT_MS = 5000;

/** Each entry runs once, in order; its index + 1 is stored in `PRAGMA user_version`. Append only, never edit. */
const MIGRATIONS: (string | ((db: Database) => void))[] = [
  `CREATE TABLE IF NOT EXISTS feedback (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     cm_version TEXT NOT NULL,
     os TEXT NOT NULL,
     device TEXT NOT NULL,
     fingerprint TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'new',
     note TEXT,
     count INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS feedback_fingerprint ON feedback(fingerprint, status);
   CREATE INDEX IF NOT EXISTS feedback_status ON feedback(status, id);
   CREATE TABLE IF NOT EXISTS occurrence (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
     body TEXT NOT NULL,
     cm_version TEXT NOT NULL,
     os TEXT NOT NULL,
     device TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS occurrence_feedback ON occurrence(feedback_id);`,
  // Idempotent posts: a retry with the same client id (per device) must not count twice. Nullable, so old rows stay valid.
  `ALTER TABLE feedback ADD COLUMN client_id TEXT;
   ALTER TABLE occurrence ADD COLUMN client_id TEXT;
   CREATE UNIQUE INDEX IF NOT EXISTS feedback_client ON feedback(device, client_id) WHERE client_id IS NOT NULL;
   CREATE UNIQUE INDEX IF NOT EXISTS occurrence_client ON occurrence(device, client_id) WHERE client_id IS NOT NULL;`,
  // Kept although nothing creates devices any more: a live database may already be at version 3 and the table may hold rows.
  `CREATE TABLE IF NOT EXISTS device (
     name TEXT PRIMARY KEY,
     token_hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL
   );`,
  migrateToV4,
  migrateToV5,
  migrateToV6,
  migrateToV7,
];

/** Opens `<dataDir>/feedback.db` (WAL) and applies pending migrations, each with its version bump in one transaction. */
export function openDb(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "feedback.db"));
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    const step = MIGRATIONS[v]!;
    db.transaction(() => {
      if (typeof step === "string") db.run(step);
      else step(db);
      db.run(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  return db;
}
