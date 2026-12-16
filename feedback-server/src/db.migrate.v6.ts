import type { Database } from "bun:sqlite";

// Why v6: triage. Near-duplicates share a `group_id` (the id of the group's first item), a category and priority are guessed
// on submit, items can be assigned to the project owner, owner-written rules run on submit, and every automatic or admin
// triage step is written to `audit`. Only adds, so the previous binary keeps working on this database; no row is rewritten.

/** Columns added to `feedback` (name, definition). Constants only: never built from request data. */
const FEEDBACK_COLUMNS: [string, string][] = [
  ["group_id", "INTEGER"],
  ["category", "TEXT"],
  ["priority", "TEXT"],
  ["assigned_to", "TEXT"],
  // Set on the sources of a merge: their reports now live on the target, so they must not be restored (that would count them twice).
  ["merged_into", "INTEGER"],
];

const TABLES = `
  CREATE TABLE IF NOT EXISTS rule (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_json TEXT NOT NULL DEFAULT '{}',
    action_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    item_id INTEGER,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}'
  );`;

const INDEXES = `
  CREATE INDEX IF NOT EXISTS feedback_group ON feedback(group_id) WHERE group_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS feedback_category ON feedback(category) WHERE category IS NOT NULL;
  CREATE INDEX IF NOT EXISTS feedback_assigned ON feedback(assigned_to) WHERE assigned_to IS NOT NULL;
  CREATE INDEX IF NOT EXISTS feedback_project_status ON feedback(project, status, id);
  CREATE INDEX IF NOT EXISTS feedback_ip_recent ON feedback(ip_hash, created_at);
  CREATE INDEX IF NOT EXISTS audit_item ON audit(item_id, id);`;

/** Adds the triage columns, the `rule` and `audit` tables and their indexes (only what is missing); safe to run again. */
export function migrateToV6(db: Database): void {
  const have = new Set((db.query("PRAGMA table_info(feedback)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, def] of FEEDBACK_COLUMNS) if (!have.has(name)) db.run(`ALTER TABLE feedback ADD COLUMN ${name} ${def}`);
  db.run(TABLES);
  db.run(INDEXES);
}
