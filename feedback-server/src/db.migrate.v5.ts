import type { Database } from "bun:sqlite";

// Why v5: the admin console trashes items softly (restore puts them back where they were) and sorts and filters lists by
// any column. `trashed_at` came with v4; this adds `trashed_from` (the status to restore to) and the indexes the console
// queries use. Only adds, so the previous binary keeps working on this database; no row is dropped or rewritten except
// the backfill of `trashed_at` for items trashed by the old PATCH.

const INDEXES = `
  CREATE INDEX IF NOT EXISTS feedback_trashed ON feedback(trashed_at) WHERE trashed_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS feedback_client_id ON feedback(client_id) WHERE client_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS feedback_updated ON feedback(updated_at);
  CREATE INDEX IF NOT EXISTS feedback_count ON feedback(count);`;

/** Adds `trashed_from` and the console indexes (only what is missing); safe to run again. */
export function migrateToV5(db: Database): void {
  const have = new Set((db.query("PRAGMA table_info(feedback)").all() as { name: string }[]).map((c) => c.name));
  if (!have.has("trashed_from")) db.run("ALTER TABLE feedback ADD COLUMN trashed_from TEXT");
  db.run(INDEXES);
  // An item trashed through the legacy PATCH has no trash date; without one the hourly purge could never take it.
  db.run("UPDATE feedback SET trashed_at = updated_at WHERE status = 'trashed' AND trashed_at IS NULL");
}
