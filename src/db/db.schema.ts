import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { dbPath } from "../app.paths.ts";

/** One migration step: SQL, or code when it needs a conditional SQLite cannot express (no ADD COLUMN IF NOT EXISTS). */
type Migration = string | ((db: Database) => void);

/** Days a tool call keeps its `detail` (as the policy audit keeps its rows). */
export const CALL_DETAIL_DAYS = 30;

// Append-only: entry i migrates user_version i -> i+1. Never edit a shipped entry.
const MIGRATIONS: Migration[] = [
  `
  CREATE TABLE files (
    path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, ino INTEGER NOT NULL,
    offset INTEGER NOT NULL, bad_lines INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, project_cwd TEXT, git_branch TEXT, title TEXT, main_agent TEXT,
    first_ts TEXT, last_ts TEXT, version TEXT, cc_cost_usd REAL
  );
  CREATE TABLE agents (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_type TEXT, description TEXT,
    tool_use_id TEXT, spawn_depth INTEGER
  );
  CREATE TABLE requests (
    message_id TEXT PRIMARY KEY, request_id TEXT, session_id TEXT NOT NULL, agent_id TEXT, ts TEXT NOT NULL,
    model TEXT NOT NULL, effort TEXT, speed TEXT, geo TEXT,
    input INTEGER NOT NULL, cache_5m INTEGER NOT NULL, cache_1h INTEGER NOT NULL, cache_read INTEGER NOT NULL,
    output INTEGER NOT NULL, thinking INTEGER NOT NULL, web_search INTEGER NOT NULL,
    cost_usd REAL /* NULL = model has no known rates */, pricing_version TEXT NOT NULL, stop_reason TEXT, is_sidechain INTEGER NOT NULL
  );
  CREATE INDEX requests_session ON requests(session_id, ts);
  CREATE INDEX requests_ts ON requests(ts);
  CREATE INDEX requests_agent ON requests(agent_id);
  CREATE TABLE prompts (
    uuid TEXT PRIMARY KEY, prompt_id TEXT, session_id TEXT NOT NULL, agent_id TEXT, ts TEXT NOT NULL,
    source TEXT, text TEXT
  );
  CREATE INDEX prompts_session ON prompts(session_id, ts);
  CREATE TABLE tool_calls (
    tool_use_id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, agent_id TEXT,
    ts TEXT NOT NULL, name TEXT NOT NULL, subagent_type TEXT, model TEXT
  );
  CREATE INDEX tool_calls_message ON tool_calls(message_id);
  CREATE TABLE compactions (
    uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT, ts TEXT NOT NULL,
    trigger TEXT, pre_tokens INTEGER, post_tokens INTEGER
  );
  `,
  `
  -- v0.2.0: new filters/facets scan sessions by last_ts/project and count agents/tools per session; without these each is a full scan.
  CREATE INDEX IF NOT EXISTS sessions_last_ts ON sessions(last_ts);
  CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project_cwd, last_ts);
  CREATE INDEX IF NOT EXISTS agents_session ON agents(session_id);
  CREATE INDEX IF NOT EXISTS tool_calls_session ON tool_calls(session_id, name);
  `,
  (db) => {
    // v0.2.1: a gateway can serve another model than the one asked for; `requested_model` (NULL = unknown, never guessed) lets the dashboard flag it.
    const has = db.query("SELECT 1 FROM pragma_table_info('requests') WHERE name = 'requested_model'").get();
    if (!has) db.run("ALTER TABLE requests ADD COLUMN requested_model TEXT");
    // Backfill: ingest is incremental by offset, so old lines are never re-read. A bogus inode makes the next sync treat every
    // file as replaced and re-read it from 0 (inserts are idempotent; the upsert only fills a NULL requested_model).
    db.run("UPDATE files SET ino = -1");
  },
  `
  -- v0.4.0: hook decisions for the Policy audit table; line_hash makes re-reads after rotation idempotent.
  -- Deliberately no tool input, path, command, cwd or prompt column: the hook never records them.
  -- Rollback: binaries older than 0.4.0 refuse a schema v4 DB (see the guard in openDb); delete data.db to downgrade (it is rebuilt by sync).
  CREATE TABLE IF NOT EXISTS policy_decisions (
    line_hash TEXT PRIMARY KEY, ts TEXT NOT NULL, session_id TEXT, agent_id TEXT, role TEXT NOT NULL,
    tool TEXT NOT NULL, cap TEXT, decision TEXT NOT NULL, rule TEXT NOT NULL, mode TEXT
  );
  CREATE INDEX IF NOT EXISTS policy_decisions_ts ON policy_decisions(ts);
  CREATE INDEX IF NOT EXISTS policy_decisions_role ON policy_decisions(role, decision, ts);
  CREATE INDEX IF NOT EXISTS policy_decisions_facets ON policy_decisions(decision, cap, tool);
  `,
  (db) => {
    // v0.4.2: unused sessions piled up in the dashboard. `archived_at` (NULL = active) hides one reversibly; it is set by
    // the user only, so no backfill. `forgotten_sessions` remembers ids deleted from this DB so sync never re-imports
    // them from the transcripts (which are never touched, so `claude --resume` still works).
    // No index on archived_at: the sessions filter is driven by the last_ts index and archived rows are a minority.
    // Rollback: binaries older than 0.4.2 refuse a schema v5 DB (guard below); delete data.db to downgrade (sync rebuilds
    // it, but archive marks and forgotten ids are lost, so forgotten sessions come back).
    const has = db.query("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'archived_at'").get();
    if (!has) db.run("ALTER TABLE sessions ADD COLUMN archived_at TEXT");
    db.run("CREATE TABLE IF NOT EXISTS forgotten_sessions (id TEXT PRIMARY KEY, forgotten_at TEXT NOT NULL)");
  },
  `
  -- v1.0.0: the session detail count and forget's delete look up compactions by session_id; without this each was a full
  -- scan. Index only, no data change. Rollback: binaries older than 1.0.0 refuse a schema v6 DB (guard in openDb);
  -- DROP INDEX compactions_session plus PRAGMA user_version = 5 downgrades without losing data.
  CREATE INDEX IF NOT EXISTS compactions_session ON compactions(session_id);
  `,
  (db) => {
    // v3.13.0: "What happened" could not say which folder, project or command a notice was about. `detail` (JSON, NULL =
    // not recorded: rows from before this version, or `logDetail` off) holds the project, target path and a redacted,
    // capped command, at the owner's `logDetail` level. No backfill: old lines never carried it. No index: the column is
    // only read with the row and searched under the same ts filter as role and rule.
    // Rollback: binaries older than 3.13.0 refuse a schema v7 DB (guard in openDb); ALTER TABLE policy_decisions DROP
    // COLUMN detail plus PRAGMA user_version = 6 downgrades, losing only the detail.
    const has = db.query("SELECT 1 FROM pragma_table_info('policy_decisions') WHERE name = 'detail'").get();
    if (!has) db.run("ALTER TABLE policy_decisions ADD COLUMN detail TEXT");
  },
  `
  -- v3.32.0: deleting a chat took what it had spent out of today's and this week's total, so the limits let more through. The cost of
  -- its last days stays here (no text, no model; see keepSpend). No backfill: what an earlier delete removed is not known any more.
  -- Rollback: binaries older than 3.32.0 refuse a schema v8 DB (guard in openDb); DROP TABLE forgotten_spend plus
  -- PRAGMA user_version = 7 downgrades, losing only those amounts.
  CREATE TABLE IF NOT EXISTS forgotten_spend (
    message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, ts TEXT NOT NULL, cost_usd REAL NOT NULL, project_cwd TEXT
  );
  CREATE INDEX IF NOT EXISTS forgotten_spend_session ON forgotten_spend(session_id, ts);
  `,
  (db) => {
    // v3.32.0: the work log could not say what a call touched or whether it failed. `detail` (JSON of project, target,
    // redacted command; NULL = not recorded) follows `logDetail`; `failed` is 0, 1 or NULL = unknown. Only files changed in
    // the last CALL_DETAIL_DAYS are marked for re-reading (ino = -1); sync spreads that over several ticks.
    // Rollback: binaries older than 3.32.0 refuse a schema v9 DB (guard in openDb); ALTER TABLE tool_calls DROP COLUMN detail,
    // DROP COLUMN failed plus PRAGMA user_version = 8 downgrades, losing only those two.
    const has = (name: string) => db.query("SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = ?").get(name);
    if (!has("detail")) db.run("ALTER TABLE tool_calls ADD COLUMN detail TEXT");
    if (!has("failed")) db.run("ALTER TABLE tool_calls ADD COLUMN failed INTEGER");
    db.query("UPDATE files SET ino = -1 WHERE mtime_ms >= ?").run(Date.now() - CALL_DETAIL_DAYS * 86_400_000);
  },
];
/** Latest `user_version` after all migrations; tests use it instead of hardcoding a number. */
export const SCHEMA_VERSION = MIGRATIONS.length;

// The live list, the budget totals and the tool names were reading a chat's whole history (65 to 820 ms each). No new schema
// number: an older program must still open the file, and it works with these indexes too.
// A helper's requests are indexed apart from a chat's own turns: with both in one index SQLite took it for the turns and
// read the turns of every chat. Both carry cost_usd, so the sums never touch the rows.
// requests_sums holds all that spend.source.ts adds up, in the order it groups by; tool_calls_use does the same for the Tools page.
const INDEXES = ["requests_session_cost", "requests_context", "requests_main_cost", "requests_agent_cost", "requests_sums", "tool_calls_use"];
const DROPPED = ["requests_session", "requests_agent", "requests_main", "tool_calls_name"];
const INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS requests_session_cost ON requests(session_id, ts, cost_usd);
  CREATE INDEX IF NOT EXISTS requests_context ON requests(session_id, (input + cache_read + cache_5m + cache_1h)) WHERE agent_id IS NULL;
  CREATE INDEX IF NOT EXISTS requests_main_cost ON requests(session_id, ts, message_id, cost_usd) WHERE agent_id IS NULL;
  CREATE INDEX IF NOT EXISTS requests_agent_cost ON requests(agent_id, model, cost_usd, ts) WHERE agent_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS requests_sums ON requests(session_id, agent_id, model, requested_model, ts, cost_usd, input, cache_5m, cache_1h, cache_read, output);
  CREATE INDEX IF NOT EXISTS tool_calls_use ON tool_calls(name, session_id, agent_id, ts);
  ${DROPPED.map((name) => `DROP INDEX IF EXISTS ${name};`).join("\n  ")}
`;

/** Only reads when the indexes are as wanted: hooks open this file many times a minute. */
function ensureIndexes(db: Database): void {
  const have = new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name));
  if (INDEXES.every((name) => have.has(name)) && !DROPPED.some((name) => have.has(name))) return;
  // IMMEDIATE: a second program opening at once waits (busy_timeout) even when its first statement has nothing to create.
  db.transaction(() => db.run(INDEX_SQL)).immediate();
}

/** Opens (and migrates) the analytics DB; file is owner-only since it may hold prompt text. */
export function openDb(path = dbPath()): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA busy_timeout = 5000");
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  if (current > MIGRATIONS.length) {
    throw new Error(`data.db schema v${current} is newer than this claude-manager (v${MIGRATIONS.length}); upgrade the binary`);
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      const step = MIGRATIONS[v]!;
      if (typeof step === "string") db.run(step);
      else step(db);
      db.run(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  ensureIndexes(db);
  return db;
}
