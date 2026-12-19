import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";

/** Latest `user_version` of telegram.db. */
export const TELEGRAM_SCHEMA_VERSION = 1;

/** Directory holding telegram.db. */
export const telegramDir = () => join(appDir(), "telegram");

/** One migration step: SQL, or code when SQLite cannot express a conditional. */
export type Migration = string | ((db: Database) => void);

// Append-only: entry i migrates user_version i -> i+1. Never edit a shipped entry.
const MIGRATIONS: Migration[] = [
  `
  -- v1: the Telegram owner channel. Own file, not data.db: data.db is rebuilt from transcripts; pairing, the poll offset
  -- and unsent messages cannot be rebuilt, and deleting this one file is the channel's full reset.
  CREATE TABLE IF NOT EXISTS tg_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- One open pairing offer at a time; the candidate waits for the owner's dashboard confirmation (H3).
  CREATE TABLE IF NOT EXISTS tg_pairing (
    id INTEGER PRIMARY KEY CHECK (id = 1), code TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    candidate_user_id INTEGER, candidate_chat_id INTEGER, candidate_name TEXT, candidate_username TEXT, candidate_at INTEGER
  );
  -- Wrong pairing codes per sender: past the limit a sender is ignored until the offer expires.
  CREATE TABLE IF NOT EXISTS tg_pair_tries (user_id INTEGER PRIMARY KEY, tries INTEGER NOT NULL, last_at INTEGER NOT NULL);
  -- Survives restarts, so a pending approval or question is not lost (M7).
  CREATE TABLE IF NOT EXISTS tg_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, text TEXT NOT NULL, buttons TEXT, dedupe TEXT,
    urgent INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL, last_error TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS tg_outbox_dedupe ON tg_outbox(dedupe) WHERE dedupe IS NOT NULL;
  CREATE INDEX IF NOT EXISTS tg_outbox_due ON tg_outbox(next_at, id);
  -- Message ids Telegram returned, to edit a message after its button is pressed and to send each dedupe once.
  CREATE TABLE IF NOT EXISTS tg_sent (
    dedupe TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL, kind TEXT NOT NULL, sent_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tg_sent_at ON tg_sent(sent_at);
  -- One random nonce per inline button; the action lives here, never in the callback data (H4).
  CREATE TABLE IF NOT EXISTS tg_callbacks (
    nonce TEXT PRIMARY KEY, action TEXT NOT NULL, target TEXT NOT NULL, chat_id INTEGER, message_id INTEGER,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS tg_callbacks_expires ON tg_callbacks(expires_at);
  `,
];

const versionOf = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

/**
 * Opens telegram.db, or another file of the telegram folder with its own `migrations` (history.db), (dir 0700, files
 * 0600, WAL) and migrates it; refuses a schema newer than this binary's.
 */
export function openTelegramDb(path = join(telegramDir(), "telegram.db"), migrations: readonly Migration[] = MIGRATIONS): Database {
  assertTestWriteSafe(path);
  const name = basename(path), latest = migrations.length;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const db = new Database(path, { create: true, strict: true });
  try {
    // busy_timeout first: switching to WAL and the schema write both contend with other processes.
    db.run("PRAGMA busy_timeout = 5000");
    db.run("PRAGMA journal_mode = WAL");
    if (versionOf(db) > latest) {
      const v = versionOf(db);
      throw new CliError(`${name} schema v${v} is newer than this claude-manager (v${latest}); upgrade the binary`);
    }
    db.transaction(() => {
      // Re-read inside the write lock: another process may have migrated while this one waited.
      for (let v = versionOf(db); v < latest; v++) {
        const m = migrations[v]!;
        if (typeof m === "string") db.run(m);
        else m(db);
        db.run(`PRAGMA user_version = ${v + 1}`);
      }
    }).immediate();
  } catch (err) {
    db.close(); // a garbage or newer file must not stay open for the life of the host
    if (err instanceof CliError) throw err;
    throw new Error(`open ${name} ${path}: ${(err as Error).message}`, { cause: err });
  }
  for (const f of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(f)) chmodSync(f, 0o600);
  return db;
}
