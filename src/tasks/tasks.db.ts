import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { addProofsTable } from "../proofs/proofs.store.ts";

/** Latest `user_version` of tasks.db. */
export const TASKS_SCHEMA_VERSION = 2;

/** Directory holding tasks.db. */
export const tasksDir = () => join(appDir(), "tasks");

/** One migration step: SQL, or code when SQLite cannot express a conditional. */
type Migration = string | ((db: Database) => void);

// Append-only: entry i migrates user_version i -> i+1. Never edit a shipped entry.
const MIGRATIONS: Migration[] = [
  `
  -- v1: the task system. Own file, not data.db: data.db is rebuilt from transcripts and deleted to downgrade; tasks cannot be rebuilt.
  -- task_cursors.pending holds TaskCreate calls whose result line was not read yet, so a host restart between the two lines loses nothing.
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER REFERENCES tasks(id),
    project TEXT NOT NULL, cwd TEXT NOT NULL, manager_id TEXT, scope TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('backlog','todo','in_progress','review','done','blocked','cancelled')),
    why TEXT, priority INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 3),
    source TEXT NOT NULL CHECK (source IN ('manager','todo','brain','owner','auto')), ext_id TEXT,
    assignee_name TEXT, assignee_role TEXT, assignee_model TEXT, est_min INTEGER, est_tokens INTEGER,
    branch TEXT, unverified INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, done_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS tasks_ext ON tasks(source, scope, ext_id) WHERE ext_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS tasks_updated ON tasks(updated_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status, updated_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS tasks_manager ON tasks(manager_id, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks(assignee_role, status);
  CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_id);
  CREATE TABLE IF NOT EXISTS task_runs (
    manager_id TEXT NOT NULL, run_key TEXT NOT NULL, task_id INTEGER NOT NULL REFERENCES tasks(id),
    agent_id TEXT, name TEXT, role TEXT NOT NULL, model TEXT, wstatus TEXT NOT NULL,
    link TEXT NOT NULL CHECK (link IN ('explicit','owner','fuzzy','auto')), rid TEXT,
    outcome TEXT CHECK (outcome IN ('verified','unverified','partial','failed','stalled','stopped')),
    commits TEXT NOT NULL DEFAULT '[]', evidence TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, tokens INTEGER,
    PRIMARY KEY (manager_id, run_key)
  );
  CREATE INDEX IF NOT EXISTS task_runs_task ON task_runs(task_id);
  CREATE INDEX IF NOT EXISTS task_runs_role ON task_runs(role, ended_at);
  CREATE INDEX IF NOT EXISTS task_runs_open ON task_runs(manager_id, ended_at);
  CREATE TABLE IF NOT EXISTS task_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id), at INTEGER NOT NULL, by TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('created','status','field','link','run','comment','held')),
    field TEXT, old TEXT, new TEXT, why TEXT, ref TEXT
  );
  CREATE INDEX IF NOT EXISTS task_history_task ON task_history(task_id, id DESC);
  CREATE INDEX IF NOT EXISTS task_history_status ON task_history(kind, at);
  CREATE TRIGGER IF NOT EXISTS task_history_no_update BEFORE UPDATE ON task_history BEGIN SELECT RAISE(ABORT, 'task_history is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS task_history_no_delete BEFORE DELETE ON task_history BEGIN SELECT RAISE(ABORT, 'task_history is append-only'); END;
  CREATE TABLE IF NOT EXISTS task_cursors (manager_id TEXT PRIMARY KEY, transcript TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0,
    offset INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0, created_n INTEGER NOT NULL DEFAULT 0, pending TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE IF NOT EXISTS task_brain (project TEXT PRIMARY KEY, mtime_ms INTEGER NOT NULL);
  `,
  `
  -- v2: an ended run keeps its worker transcript until its token sum is done, so a host restart does not lose the pending sums.
  ALTER TABLE task_runs ADD COLUMN transcript TEXT;
  CREATE INDEX IF NOT EXISTS task_runs_tokens ON task_runs(ended_at) WHERE tokens IS NULL AND transcript IS NOT NULL;
  `,
];

// Every task list asks which of the page's workers also ran another task (no $ cost for those); without this index that lookup
// scans all of task_runs on each 10 s board poll. It is created on every open, outside the versioned steps, so user_version stays
// put: an older binary still opens the db (a downgrade keeps working) and simply ignores the extra index.
const WORKER_INDEX = "CREATE INDEX IF NOT EXISTS task_runs_agent ON task_runs(agent_id) WHERE agent_id IS NOT NULL";

/**
 * A task promised in a Telegram conversation remembers that chat (`origin`, JSON ChannelOrigin), so its completion is sent
 * there. Added on open like WORKER_INDEX, without a version bump, so an older binary still opens the db: every INSERT names
 * its columns, and a nullable column with no default is simply left empty by it. SQLite has no ADD COLUMN IF NOT EXISTS.
 */
function addOriginColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all();
  if (!cols.some((c) => c.name === "origin")) db.run("ALTER TABLE tasks ADD COLUMN origin TEXT");
}

/**
 * Owner requests and research/plan docs on the board: `kind`, `doc`, `label` (a request's short name) and `result` (what a closed
 * one came to) columns on tasks, the owner-message inbox and the doc index.
 * Added on every open like addOriginColumn, without a version bump, so an older binary still opens the db and ignores them (the
 * `source` CHECK cannot be widened without rebuilding the table, so requests and docs reuse the existing source values).
 */
function addRequestsAndDocs(db: Database): void {
  const cols = new Set(db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((c) => c.name));
  for (const c of ["kind", "doc", "label", "result"]) if (!cols.has(c)) db.run(`ALTER TABLE tasks ADD COLUMN ${c} TEXT`);
  db.run("CREATE INDEX IF NOT EXISTS tasks_doc ON tasks(doc) WHERE doc IS NOT NULL");
  db.run(`CREATE TABLE IF NOT EXISTS task_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, manager_id TEXT NOT NULL, project TEXT NOT NULL, cwd TEXT NOT NULL,
    channel TEXT NOT NULL, msg_uuid TEXT NOT NULL UNIQUE, text TEXT NOT NULL, at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open', task_id INTEGER REFERENCES tasks(id), nudged_at INTEGER, filed_at INTEGER, filed_by TEXT
  )`);
  db.run("CREATE INDEX IF NOT EXISTS task_inbox_open ON task_inbox(manager_id, state, at)");
  db.run("CREATE TABLE IF NOT EXISTS task_turns (manager_id TEXT PRIMARY KEY, ended_at INTEGER NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS task_docs (project TEXT NOT NULL, path TEXT NOT NULL, mtime_ms INTEGER NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0, indexed_at INTEGER NOT NULL DEFAULT 0, task_id INTEGER, PRIMARY KEY (project, path))");
  // `hash`: content hash kept only for a file indexed within the racy window of its mtime (see tasks.docs.ts); older binaries ignore it.
  const docCols = db.query<{ name: string }, []>("PRAGMA table_info(task_docs)").all();
  if (!docCols.some((c) => c.name === "hash")) db.run("ALTER TABLE task_docs ADD COLUMN hash TEXT");
}

/**
 * Questions that wait on the owner, and what he put off in the "Needs you" list (shapes: needs/needs.types.ts). Own tables, so
 * they never inflate the task counts. Made on every open like addRequestsAndDocs, without a version bump: an older binary ignores them.
 */
function addQuestionsAndSnooze(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS owner_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, manager_id TEXT NOT NULL, project TEXT NOT NULL,
    task_id INTEGER REFERENCES tasks(id), text TEXT NOT NULL, recommend TEXT, options TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'tool', asked_at INTEGER NOT NULL, passed INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'open', answer TEXT, by TEXT, closed_at INTEGER, why TEXT,
    delivery_uuid TEXT, delivered_at INTEGER
  )`);
  db.run("CREATE INDEX IF NOT EXISTS owner_questions_open ON owner_questions(state, manager_id, asked_at)");
  // Settled questions are kept, so every repeated read needs a way around them: the answers on their way, a task's, his message's, a chat's recent ones.
  db.run("CREATE INDEX IF NOT EXISTS owner_questions_waiting ON owner_questions(state, closed_at, id) WHERE delivered_at IS NULL");
  db.run("CREATE INDEX IF NOT EXISTS owner_questions_task ON owner_questions(task_id) WHERE task_id IS NOT NULL");
  db.run("CREATE INDEX IF NOT EXISTS owner_questions_delivery ON owner_questions(delivery_uuid) WHERE delivery_uuid IS NOT NULL");
  db.run("CREATE INDEX IF NOT EXISTS owner_questions_closed ON owner_questions(manager_id, closed_at)");
  db.run("CREATE TABLE IF NOT EXISTS needs_snooze (key TEXT PRIMARY KEY, until INTEGER NOT NULL, by TEXT NOT NULL)");
  // His questions about an item (needs.ask.host.ts). `uuid`: the turn that asks; `gone_at`: since when the item is off the list.
  db.run(`CREATE TABLE IF NOT EXISTS needs_asks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, manager_id TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
    state TEXT NOT NULL, answer TEXT, why TEXT, uuid TEXT NOT NULL, gone_at INTEGER
  )`);
}

/** One picture per option (JSON list; null = none), added on open like addOriginColumn. */
function addPicturesColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(owner_questions)").all();
  if (!cols.some((c) => c.name === "pictures")) db.run("ALTER TABLE owner_questions ADD COLUMN pictures TEXT");
  db.run("CREATE INDEX IF NOT EXISTS owner_questions_pictures ON owner_questions(id) WHERE pictures IS NOT NULL");
}

/** The dashboard page a question is about (null = none), added on open like addPicturesColumn. */
function addPlaceColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(owner_questions)").all();
  if (!cols.some((c) => c.name === "place")) db.run("ALTER TABLE owner_questions ADD COLUMN place TEXT");
}

/**
 * Requests put off (`until`) or kept (null) by a decision (tasks.decide.ts). Made on every open like addRequestsAndDocs, without
 * a version bump: an older binary ignores it, and a move it makes voids the hold.
 */
function addTaskHolds(db: Database): void {
  db.run("CREATE TABLE IF NOT EXISTS task_holds (task_id INTEGER PRIMARY KEY, until INTEGER, from_status TEXT NOT NULL, by TEXT NOT NULL, why TEXT, at INTEGER NOT NULL)");
}

/**
 * A request thought about again (src/rethink/rethink.store.ts): its notes and skips, and the ways of a note with how each went.
 * Made on every open like addRequestsAndDocs, without a version bump: an older binary ignores them.
 */
function addRethinkTables(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS rethink_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, kind TEXT NOT NULL, why TEXT NOT NULL,
    root_cause TEXT, sources TEXT, first_way INTEGER, works_when TEXT, stop_when TEXT, links_unchecked INTEGER NOT NULL DEFAULT 0
  )`);
  db.run("CREATE INDEX IF NOT EXISTS rethink_notes_task ON rethink_notes(task_id, id)");
  db.run(`CREATE TABLE IF NOT EXISTS rethink_ways (
    note_id INTEGER NOT NULL, n INTEGER NOT NULL, name TEXT NOT NULL, chance REAL NOT NULL, cost TEXT NOT NULL, proof TEXT NOT NULL, unusual INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open', learned TEXT, started_at INTEGER, ended_at INTEGER, PRIMARY KEY (note_id, n)
  ) WITHOUT ROWID`);
}

/**
 * Which task waits for which (TaskUpdate's addBlockedBy/addBlocks). Made on every open like addRequestsAndDocs, without a
 * version bump and without foreign keys: an older binary never reads or writes it.
 */
function addTaskLinks(db: Database): void {
  db.run("CREATE TABLE IF NOT EXISTS task_links (task_id INTEGER NOT NULL, waits_for INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (task_id, waits_for)) WITHOUT ROWID");
}

/** What a done task was before a late follow-up opened it (tasks.reopen.ts). Made on every open like addRequestsAndDocs, without a version bump. */
function addReopened(db: Database): void {
  db.run("CREATE TABLE IF NOT EXISTS task_reopened (task_id INTEGER PRIMARY KEY, row INTEGER NOT NULL, old TEXT NOT NULL, ref TEXT, result TEXT, done_at INTEGER, unverified INTEGER NOT NULL, at INTEGER NOT NULL)");
}

/** When a resume last opened an ended run, so an older report is not taken for the follow-up's. Added on open like addOriginColumn. */
function addResumedColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(task_runs)").all();
  if (!cols.some((c) => c.name === "resumed_at")) db.run("ALTER TABLE task_runs ADD COLUMN resumed_at INTEGER");
}

/** Every time a run ended, as a JSON list; a resume clears ended_at. Added on open like addResumedColumn. */
function addEndsColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(task_runs)").all();
  if (!cols.some((c) => c.name === "ends")) db.run("ALTER TABLE task_runs ADD COLUMN ends TEXT");
}

/** A resumed run that moves no status (tasks.sync.ts); a column, as `link` has a CHECK. Added on open like addResumedColumn. */
function addAsideColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(task_runs)").all();
  if (!cols.some((c) => c.name === "aside")) db.run("ALTER TABLE task_runs ADD COLUMN aside INTEGER NOT NULL DEFAULT 0");
}

/**
 * What keeps a request from being forgotten: the reminder budget per manager, which task was already reminded, project key
 * aliases, a request's separate wishes and the answer and still_wrong columns of the inbox (so call it after addRequestsAndDocs,
 * which makes that table). Made on every open like addRequestsAndDocs, without a version bump: an older binary ignores all of it.
 */
function addNothingForgotten(db: Database): void {
  db.run("CREATE TABLE IF NOT EXISTS drive_state (manager_id TEXT PRIMARY KEY, day TEXT NOT NULL, count INTEGER NOT NULL, no_progress INTEGER NOT NULL, sig TEXT, next_at INTEGER NOT NULL)");
  const state = db.query<{ name: string }, []>("PRAGMA table_info(drive_state)").all();
  if (!state.some((c) => c.name === "woke_at")) db.run("ALTER TABLE drive_state ADD COLUMN woke_at INTEGER NOT NULL DEFAULT 0");
  db.run("CREATE TABLE IF NOT EXISTS task_reminded (task_id INTEGER PRIMARY KEY, at INTEGER NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS project_keys (alias TEXT PRIMARY KEY, key TEXT NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS task_wishes (task_id INTEGER NOT NULL, n INTEGER NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', note TEXT, at INTEGER, by TEXT, PRIMARY KEY (task_id, n))");
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(task_inbox)").all();
  if (!cols.some((c) => c.name === "answer")) db.run("ALTER TABLE task_inbox ADD COLUMN answer TEXT");
  // Whether the manager said the message means finished work is still wrong: 1, 0, NULL when not said.
  if (!cols.some((c) => c.name === "still_wrong")) db.run("ALTER TABLE task_inbox ADD COLUMN still_wrong INTEGER");
}

/** What Central handed out (host/central.handoffs.ts). Made on every open like addRequestsAndDocs, without a version bump. */
function addCentralHandoffs(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS central_handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, project TEXT NOT NULL, cwd TEXT NOT NULL, manager_id TEXT NOT NULL,
    text TEXT NOT NULL, inbox_ids TEXT NOT NULL DEFAULT '[]', delivered TEXT NOT NULL,
    report_kind TEXT, report_title TEXT, report_at INTEGER
  )`);
}

/** News not sent straight to Telegram (host/central.news.ts). Made on every open like addRequestsAndDocs, without a version bump. */
function addCentralNews(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS central_news (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, project_key TEXT NOT NULL, project TEXT NOT NULL,
    manager_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('direct','waiting','bundled','held')), reason TEXT, dedupe TEXT UNIQUE, sent_at INTEGER
  )`);
  db.run("CREATE INDEX IF NOT EXISTS central_news_state ON central_news(state, at)");
  db.run("CREATE INDEX IF NOT EXISTS central_news_project ON central_news(project_key, id)");
}

/**
 * The minutes of an owner request are its manager's plan (tasks.size.ts). Older binaries wrote each helper's time limit there, so a
 * value the host wrote last is taken back. Done on every open, without a version bump, because such a binary may have run since.
 */
function clearHelperMinutes(db: Database): void {
  db.run(`UPDATE tasks SET est_min = NULL WHERE est_min IS NOT NULL AND source = 'owner' AND parent_id IS NULL AND COALESCE(kind, 'request') = 'request'
    AND (SELECT h.by FROM task_history h WHERE h.task_id = tasks.id AND h.field = 'estMin' ORDER BY h.id DESC LIMIT 1) = 'host'`);
}

const versionOf = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

/** Opens tasks.db (dir 0700, files 0600, WAL, foreign keys on) and migrates it; refuses a schema newer than this binary's. */
export function openTasksDb(path = join(tasksDir(), "tasks.db")): Database {
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const db = new Database(path, { create: true, strict: true });
  try {
    // busy_timeout first: switching to WAL and the schema write both contend with other processes.
    db.run("PRAGMA busy_timeout = 5000");
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA foreign_keys = ON");
    if (versionOf(db) > TASKS_SCHEMA_VERSION) {
      const v = versionOf(db);
      throw new CliError(`tasks.db schema v${v} is newer than this claude-manager (v${TASKS_SCHEMA_VERSION}); upgrade the binary`);
    }
    db.transaction(() => {
      // Re-read inside the write lock: another process may have migrated while this one waited.
      for (let v = versionOf(db); v < MIGRATIONS.length; v++) {
        const m = MIGRATIONS[v]!;
        if (typeof m === "string") db.run(m);
        else m(db);
        db.run(`PRAGMA user_version = ${v + 1}`);
      }
      db.run(WORKER_INDEX);
      addOriginColumn(db);
      addRequestsAndDocs(db);
      addQuestionsAndSnooze(db);
      addPicturesColumn(db);
      addPlaceColumn(db);
      addCentralHandoffs(db);
      addCentralNews(db);
      addProofsTable(db); // made on every open, like addRequestsAndDocs: an older binary ignores it
      addTaskHolds(db);
      addRethinkTables(db);
      addTaskLinks(db);
      addReopened(db);
      addResumedColumn(db);
      addAsideColumn(db);
      addEndsColumn(db);
      addNothingForgotten(db);
      clearHelperMinutes(db);
    }).immediate();
  } catch (err) {
    db.close(); // a garbage or newer file must not stay open for the life of the host
    if (err instanceof CliError) throw err;
    throw new Error(`open tasks.db ${path}: ${(err as Error).message}`, { cause: err });
  }
  for (const f of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(f)) chmodSync(f, 0o600);
  return db;
}
