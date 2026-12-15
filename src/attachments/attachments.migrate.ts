import type { Database } from "bun:sqlite";

// The link model of attachments.db, added beside the first schema (additive only: an older binary still opens the file).
// Why: one message, and so one image row, is shown by many chats (a fork, a resume copy, an outside continue, a /clear that
// starts a new session). The first schema gave each row one owner session and moved it to the trash with that session, so a
// live chat that also showed the message lost the image. A link says "this session shows this message"; Delete moves links,
// and a row goes to the trash only when no live link is left.

/** `PRAGMA user_version` of attachments.db once the links exist. */
export const LINKS_VERSION = 1;

export const LINKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS attachment_links (uuid TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY (uuid, session_id));
CREATE INDEX IF NOT EXISTS attachment_links_session ON attachment_links(session_id);
-- Links of deleted chats, by trash batch, so Undo puts back exactly what that Delete took.
CREATE TABLE IF NOT EXISTS trashed_links (batch TEXT NOT NULL, uuid TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY (batch, uuid, session_id));
CREATE INDEX IF NOT EXISTS trashed_links_uuid ON trashed_links(uuid);
-- Rows whose last live link went to the trash. The batch is in the key: trashed_attachments keyed (uuid, idx) kept only the
-- last batch of a message deleted twice, so Undo of the first lost its images.
CREATE TABLE IF NOT EXISTS trashed_rows (
  batch TEXT NOT NULL, uuid TEXT NOT NULL, idx INTEGER NOT NULL, manager_id TEXT NOT NULL, session_id TEXT NOT NULL,
  kind TEXT NOT NULL, sha TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, bytes INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (batch, uuid, idx)
);
CREATE INDEX IF NOT EXISTS trashed_rows_uuid ON trashed_rows(uuid);
CREATE INDEX IF NOT EXISTS trashed_rows_sha ON trashed_rows(sha);
`;

const COLS = "uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at";
const versionOf = (db: Database): number => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

/**
 * Creates the link tables and, once (user_version), links each existing row to the session it was recorded under and copies
 * the old trash into `trashed_rows`/`trashed_links` under the same batch. The old rows stay: they are the mirror an older
 * binary's blob sweep counts (attachments.trash.ts). Runs once only because a later backfill would re-link a row whose link
 * was trashed; the version is read inside a write transaction, so two processes opening the file never both backfill.
 */
export function migrateLinks(db: Database): void {
  db.run(LINKS_SCHEMA);
  db.transaction(() => {
    if (versionOf(db) >= LINKS_VERSION) return;
    db.run("INSERT OR IGNORE INTO attachment_links (uuid, session_id) SELECT uuid, session_id FROM message_attachments");
    db.run("INSERT OR IGNORE INTO trashed_links (batch, uuid, session_id) SELECT batch, uuid, session_id FROM trashed_attachments");
    db.run(`INSERT OR IGNORE INTO trashed_rows (batch, ${COLS}) SELECT batch, ${COLS} FROM trashed_attachments`);
    db.run(`PRAGMA user_version = ${LINKS_VERSION}`);
  }).immediate();
}

/** `PRAGMA user_version` once chats that moved session before the links existed are linked (`linkMovedChats`). */
export const MOVED_VERSION = 2;

/**
 * Once, at host start: a chat that moved to a new session (/clear, a resume under another id) before the links existed never
 * linked its earlier sessions' messages. The record keeps only its first session (`id`) and the current one, but each row
 * keeps the chat that recorded it (`manager_id`), so every message the chat recorded, plus those its first session links,
 * is linked to the current session. Returns how many links were added.
 */
export function linkMovedChats(db: Database, chats: readonly { id: string; sessionId?: string }[]): number {
  return db.transaction(() => {
    if (versionOf(db) >= MOVED_VERSION) return 0;
    const put = db.query(`INSERT OR IGNORE INTO attachment_links (uuid, session_id) SELECT uuid, $to FROM
      (SELECT uuid FROM message_attachments WHERE manager_id = $id UNION SELECT uuid FROM attachment_links WHERE session_id = $id)`);
    let added = 0;
    for (const c of chats) if (c.sessionId && c.sessionId !== c.id) added += put.run({ id: c.id, to: c.sessionId }).changes;
    db.run(`PRAGMA user_version = ${MOVED_VERSION}`);
    return added;
  }).immediate();
}
