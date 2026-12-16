import type { Database } from "bun:sqlite";

// Why v4: the server becomes an open inbox. Reports carry a project and a machine, readers claim items, and abuse
// controls need hashed sender/ip. Everything here only adds, so the previous binary keeps working on this database
// (it ignores unknown columns and tables) and no row is ever dropped.

/** Columns added to `feedback` (name, definition). Constants only: they are never built from request data. */
const FEEDBACK_COLUMNS: [string, string][] = [
  ["project", "TEXT NOT NULL DEFAULT ''"],
  ["machine", "TEXT NOT NULL DEFAULT ''"],
  ["labels", "TEXT NOT NULL DEFAULT '[]'"],
  ["claimed_by", "TEXT"],
  ["claimed_at", "INTEGER"],
  ["sender_hash", "TEXT NOT NULL DEFAULT ''"],
  ["ip_hash", "TEXT NOT NULL DEFAULT ''"],
  ["trashed_at", "INTEGER"],
];

const TABLES = `
  CREATE TABLE IF NOT EXISTS reader_token (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    token_hash TEXT NOT NULL UNIQUE,
    projects TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS project_owner (
    project TEXT NOT NULL,
    token_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (project, token_name)
  );
  CREATE TABLE IF NOT EXISTS project_info (
    project TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS comment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS block (
    kind TEXT NOT NULL CHECK (kind IN ('sender','ip','project')),
    value TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    hits INTEGER NOT NULL DEFAULT 0,
    last_hit_at INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (kind, value)
  );
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );`;

const INDEXES = `
  CREATE INDEX IF NOT EXISTS feedback_project ON feedback(project, status, id);
  CREATE INDEX IF NOT EXISTS feedback_created ON feedback(created_at);
  CREATE INDEX IF NOT EXISTS occurrence_created ON occurrence(created_at);
  CREATE INDEX IF NOT EXISTS comment_feedback ON comment(feedback_id);`;

/** Adds the inbox columns and tables (only what is missing) and maps the old statuses; safe to run again. */
export function migrateToV4(db: Database): void {
  const have = new Set((db.query("PRAGMA table_info(feedback)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, def] of FEEDBACK_COLUMNS) if (!have.has(name)) db.run(`ALTER TABLE feedback ADD COLUMN ${name} ${def}`);
  db.run(TABLES);
  db.run(INDEXES);
  // Old items keep their sender's name as the machine.
  db.run("UPDATE feedback SET machine = device WHERE machine = ''");
  // Old statuses fold into the five new ones; the old meaning survives as a label or the claimer 'owner' (the project owner
  // accepted the item). Nothing becomes trashed or spam: no item is hidden by the upgrade.
  db.run("UPDATE feedback SET status = 'claimed', claimed_by = 'owner', claimed_at = updated_at WHERE status = 'accepted'");
  db.run("UPDATE feedback SET status = 'done', labels = '[\"duplicate\"]' WHERE status = 'duplicate'");
  db.run("UPDATE feedback SET status = 'done', labels = '[\"rejected\"]' WHERE status = 'rejected'");
}
