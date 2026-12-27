import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { migrateLinks } from "./attachments.migrate.ts";
import { MISSING, type AttachmentItem, type AttachmentRef } from "./attachments.types.ts";

// The durable chat image store: content-addressed blobs (`<appDir>/attachments/blobs/<sha256>`) plus one row per image of a
// message (or a tool result) in attachments.db. Shared by the host (writes on send and on tool results) and the server (reads).

export const attachmentsDir = () => join(appDir(), "attachments");
export const blobsDir = () => join(attachmentsDir(), "blobs");
export const blobPath = (sha: string) => join(blobsDir(), sha);
export const thumbsDir = () => join(attachmentsDir(), "thumbs");
export const thumbPath = (sha: string) => join(thumbsDir(), `${sha}.webp`);
/** Removes a stored image file and its thumbnail (either may be gone already). */
export function removeBlob(sha: string): void {
  rmSync(blobPath(sha), { force: true });
  rmSync(thumbPath(sha), { force: true });
}
/** Size of a stored image file on disk, 0 when it is gone. */
export function blobSize(sha: string): number {
  try {
    return statSync(blobPath(sha)).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`attachments: cannot stat blob ${sha}: ${(err as Error).message}`, { cause: err });
  }
}
/** Most rows one attachment-list page returns. */
export const LIST_MAX = 100;

const SCHEMA = `
-- Why this table exists: the transcript keeps an image only as base64 inside Claude's own file, and the staged upload was
-- deleted after 24 h with nothing pointing at it, so sent images vanished from the chat. A row ties each image of a message
-- (by its uuid, which is also the transcript entry uuid) or of a tool result (by its tool call id) to a stored blob.
-- Own file, not data.db: data.db is rebuilt from transcripts and deleted to downgrade; these rows cannot be rebuilt.
CREATE TABLE IF NOT EXISTS message_attachments (
  uuid TEXT NOT NULL, idx INTEGER NOT NULL, manager_id TEXT NOT NULL, session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user','tool')), sha TEXT NOT NULL, mime TEXT NOT NULL, name TEXT,
  bytes INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uuid, idx)
);
CREATE INDEX IF NOT EXISTS message_attachments_manager ON message_attachments(manager_id, at DESC);
CREATE INDEX IF NOT EXISTS message_attachments_sha ON message_attachments(sha);
-- The first trash table (one batch per message). The link model uses trashed_rows, and keeps this one as a mirror of it:
-- an older binary (after a downgrade) counts only this table and the live one before it deletes a blob.
CREATE TABLE IF NOT EXISTS trashed_attachments (
  batch TEXT NOT NULL, uuid TEXT NOT NULL, idx INTEGER NOT NULL, manager_id TEXT NOT NULL, session_id TEXT NOT NULL,
  kind TEXT NOT NULL, sha TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, bytes INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (uuid, idx)
);
CREATE INDEX IF NOT EXISTS trashed_attachments_batch ON trashed_attachments(batch);
CREATE INDEX IF NOT EXISTS trashed_attachments_sha ON trashed_attachments(sha);
-- Why: an image the owner deletes from a message must not come back from Claude's transcript copy. One tombstone per deleted
-- image (its rows wait in trashed_rows under the batch); kept after the purge (purged_at) so the message still says why.
CREATE TABLE IF NOT EXISTS deleted_attachments (
  uuid TEXT NOT NULL, idx INTEGER NOT NULL, batch TEXT NOT NULL, manager_id TEXT NOT NULL, session_id TEXT NOT NULL,
  mime TEXT NOT NULL, name TEXT, bytes INTEGER NOT NULL, deleted_at INTEGER NOT NULL, purged_at INTEGER, PRIMARY KEY (uuid, idx)
);
CREATE INDEX IF NOT EXISTS deleted_attachments_batch ON deleted_attachments(batch);
-- Why: rows of chats removed outside the chat trash (Claude Code's own cleanup, sessions forget) kept their files forever.
-- The first storage tick that sees no chat of a row on disk notes since when; the row goes after ORPHAN_KEEP_DAYS of that.
CREATE TABLE IF NOT EXISTS attachment_orphans (uuid TEXT NOT NULL, idx INTEGER NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (uuid, idx));
-- Why: a picture a message carried from an earlier one looks like its own in message_attachments, so quoting that message
-- would number it as its own, and a second write of the same turn would label it wrongly.
CREATE TABLE IF NOT EXISTS carried_attachments (uuid TEXT NOT NULL, sha TEXT NOT NULL, n INTEGER, earlier INTEGER NOT NULL, PRIMARY KEY (uuid, sha));
`;

/** What a carried picture's label said: its number in its own message, and which earlier message that was. */
export interface CarriedMark { sha: string; n: number; earlier: number }

export function markCarried(uuid: string, marks: readonly CarriedMark[], db = attachmentsDb()): void {
  const put = db.prepare("INSERT OR REPLACE INTO carried_attachments (uuid, sha, n, earlier) VALUES ($uuid, $sha, $n, $earlier)");
  db.transaction(() => { for (const m of marks) put.run({ uuid, sha: m.sha, n: m.n, earlier: m.earlier }); })();
}

/** The carried pictures of message `uuid`, by blob. */
export const carriedOf = (uuid: string, db = attachmentsDb()): Map<string, CarriedMark> =>
  new Map(db.query<CarriedMark, [string]>("SELECT sha, n, earlier FROM carried_attachments WHERE uuid = ?").all(uuid).map((m) => [m.sha, m]));

/** One stored image row. */
export interface AttachmentRow { uuid: string; idx: number; manager_id: string; session_id: string; kind: "user" | "tool"; sha: string; mime: string; name: string | null; bytes: number; by: string; at: number }

const open = new Map<string, Database>();

/** The store's database (owner-only folder and file, WAL), created on first use and kept open per path. */
export function attachmentsDb(): Database {
  const path = join(attachmentsDir(), "attachments.db");
  const known = open.get(path);
  if (known) return known;
  assertTestWriteSafe(path);
  mkdirSync(attachmentsDir(), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  db.run(SCHEMA);
  migrateLinks(db);
  for (const f of [`${path}-wal`, `${path}-shm`]) if (existsSync(f)) chmodSync(f, 0o600); // as tasks.db: the WAL holds the same rows
  open.set(path, db);
  return db;
}

/** Writes `bytes` as the blob `sha` unless it is there already (tmp file + rename, owner-only). */
export function putBlob(sha: string, bytes: Uint8Array): void {
  const path = blobPath(sha);
  if (existsSync(path)) return;
  assertTestWriteSafe(path);
  mkdirSync(blobsDir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`attachments: cannot store blob ${sha}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Links `sessionId` to the messages (uuids or tool call ids) it shows, so their images live as long as any linked chat does.
 * The one place links are made: on record, on a history read, and when a chat moves to a new session.
 */
export function linkRows(uuids: readonly string[], sessionId: string, db = attachmentsDb()): void {
  const put = db.prepare("INSERT OR IGNORE INTO attachment_links (uuid, session_id) VALUES (?, ?)");
  db.transaction(() => { for (const u of new Set(uuids)) put.run(u, sessionId); })();
}

/** Messages `sessionId` is linked to (a /clear or a resume under another id links the new session to them). */
export const linkedUuids = (sessionId: string, db = attachmentsDb()): string[] =>
  db.query<{ uuid: string }, [string]>("SELECT uuid FROM attachment_links WHERE session_id = ?").all(sessionId).map((r) => r.uuid);

/** Records rows and links each to its session; a row already there (same uuid and index) keeps its name and sender unless it had none, and gains the link. */
export function recordRows(rows: readonly AttachmentRow[], db = attachmentsDb()): void {
  const put = db.prepare(`INSERT INTO message_attachments (uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at)
    VALUES ($uuid, $idx, $manager_id, $session_id, $kind, $sha, $mime, $name, $bytes, $by, $at)
    ON CONFLICT (uuid, idx) DO UPDATE SET name = COALESCE(name, excluded.name)`);
  db.transaction(() => {
    for (const r of rows) {
      put.run({ ...r });
      linkRows([r.uuid], r.session_id, db);
    }
  })();
}

/** Records `rows` as the first images of message `uuid` (index 0..n-1), moving the images it already has after them, in one transaction. */
export function recordAhead(uuid: string, rows: readonly AttachmentRow[], db = attachmentsDb()): void {
  db.transaction(() => {
    const own = rowsFor([uuid], db).get(uuid) ?? [];
    db.run("DELETE FROM message_attachments WHERE uuid = ?", [uuid]);
    recordRows([...rows, ...own].map((r, idx) => ({ ...r, uuid, idx })), db);
  })();
}

/** Removes the rows and links of one message (a send that failed before it reached Claude). Blobs stay: another row may share them. */
export function dropRows(uuid: string, db = attachmentsDb()): void {
  db.transaction(() => {
    db.run("DELETE FROM message_attachments WHERE uuid = ?", [uuid]);
    db.run("DELETE FROM attachment_links WHERE uuid = ?", [uuid]);
    db.run("DELETE FROM carried_attachments WHERE uuid = ?", [uuid]);
  })();
}

/** Rows of the given message uuids / tool call ids in one query, grouped by uuid and ordered by index. */
export function rowsFor(uuids: readonly string[], db = attachmentsDb()): Map<string, AttachmentRow[]> {
  const out = new Map<string, AttachmentRow[]>();
  const unique = [...new Set(uuids)];
  if (!unique.length) return out;
  const rows = db.query<AttachmentRow, string[]>(`SELECT * FROM message_attachments WHERE uuid IN (${unique.map(() => "?").join(",")}) ORDER BY uuid, idx`).all(...unique);
  for (const r of rows) out.set(r.uuid, [...(out.get(r.uuid) ?? []), r]);
  return out;
}

/** The ref the chat shows for a row: the blob's key, or a placeholder reason when the blob is gone. */
export function refOfRow(r: AttachmentRow): AttachmentRef {
  const base = { mime: r.mime, size: r.bytes, ...(r.name ? { name: r.name } : {}) };
  return existsSync(blobPath(r.sha)) ? { key: r.sha, ...base } : { ...base, missing: MISSING.removed };
}

/** Where a list page stopped: the last row's (time, message id, index), the order the list is sorted by. */
export interface ListCursor { at: number; uuid: string; idx: number }
/** `<at>:<idx>:<uuid>`, the `next` the list API hands out. */
export const cursorText = (c: ListCursor): string => `${c.at}:${c.idx}:${c.uuid}`;
/** The cursor in `text`, or null when it is not one. */
export function parseCursor(text: string): ListCursor | null {
  const m = /^(\d{1,16}):(\d{1,4}):(.{1,200})$/.exec(text);
  return m ? { at: Number(m[1]), idx: Number(m[2]), uuid: m[3]! } : null;
}

/** One page of a chat's stored images, newest first, then by message and index; `before` is the previous page's `next`, so a page boundary inside one message loses nothing. */
export function listFor(managerId: string, o: { before?: ListCursor; limit?: number; kind?: AttachmentItem["kind"] } = {}, db = attachmentsDb()): { items: AttachmentItem[]; next: string | null } {
  const limit = Math.min(Math.max(1, Math.trunc(o.limit ?? LIST_MAX)), LIST_MAX);
  const c = o.before ?? { at: Number.MAX_SAFE_INTEGER, uuid: "", idx: -1 };
  const rows = db.query<AttachmentRow, Record<string, string | number>>(`SELECT * FROM message_attachments WHERE manager_id = $m AND ($kind = '' OR kind = $kind)
    AND (at < $at OR (at = $at AND (uuid > $uuid OR (uuid = $uuid AND idx > $idx)))) ORDER BY at DESC, uuid, idx LIMIT $n`)
    .all({ m: managerId, kind: o.kind ?? "", at: c.at, uuid: c.uuid, idx: c.idx, n: limit + 1 });
  const page = rows.slice(0, limit);
  const items = page.map((r) => ({ ...refOfRow(r), key: r.sha, uuid: r.uuid, idx: r.idx, kind: r.kind, by: r.by, at: r.at }));
  const last = page.at(-1);
  return { items, next: rows.length > limit && last ? cursorText(last) : null };
}
