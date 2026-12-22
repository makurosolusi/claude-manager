import type { Database } from "bun:sqlite";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { peopleDir, pruneOwnKeys, refuseLink } from "./people.db.ts";
import { fileRow, filesDir, removeBytes } from "./people.files.ts";
import { queueControl } from "./people.out.ts";
import { noMessage, type MessageRow } from "./people.store.ts";
import { FILE_ID_RE } from "./people.wire.ts";

// What goes away: messages and chats the owner or the other side deletes, messages past the chat's keep days, uploads nobody sent,
// old private keys, and files without a row. A deleted message leaves its empty row with its id: that is the mark against replays.

const DAY_MS = 86_400_000;
/** An upload that no message took, or that a crash cut off. */
const STAGED_KEEP_MS = DAY_MS;
export const MARKS_MAX = 500;

/**
 * Empties a message, deletes its file's row and takes it out of the queue. Returns the file ids whose bytes must go. A file being received
 * is cancelled over there. An own one on its way is cancelled only when the message goes for `both`; deleted only here, they get it to
 * the end as if nothing happened: the row stays without its name until then (`dropDetached`).
 */
function wipe(db: Database, m: MessageRow, gone: 1 | 2, both: boolean): string[] {
  const f = m.file ? fileRow(db, m.file) : null;
  const detach = f?.state === "moving" && m.mine === 1 && !both && m.state !== "waiting" && m.state !== "failed";
  if (detach) db.query("UPDATE files SET name = '', thumb = NULL, picture = NULL WHERE id = ?").run(f.id);
  else if (f?.state === "moving" || f?.state === "nospace") queueControl(db, m.device, { t: "cancel", id: f.wire });
  if (f && !detach) db.query("DELETE FROM files WHERE id = ?").run(f.id);
  if (m.mine) db.query("DELETE FROM out WHERE device = ? AND id = ? AND kind = 'msg'").run(m.device, m.id);
  db.query("UPDATE messages SET kind = 'msg', text = '', re = NULL, file = NULL, gone = ?1, at = CASE WHEN ?1 = 2 THEN 0 ELSE at END WHERE seq = ?2").run(gone, m.seq);
  return f && !detach ? [f.id] : [];
}

/** Removes own files whose message was deleted here and that are not on their way any more, or have been for 30 days. */
export function dropDetached(db: Database, now: number, dir = appDir()): void {
  const ids = db.query(`DELETE FROM files WHERE mine = 1 AND device IS NOT NULL AND (state <> 'moving' OR at <= ?)
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.device = files.device AND m.file = files.id) RETURNING id`).all(now - 30 * DAY_MS) as { id: string }[];
  removeBytes(ids.map((r) => r.id), dir);
}

/** Wipes the messages `sql` selects in one transaction, then removes their files; a crash in between leaves files for `sweepFiles`. */
function wipeAll(db: Database, gone: 1 | 2, dir: string, sql: string, args: (string | number)[], also: (rows: MessageRow[]) => void = () => undefined, both = false): number {
  const { rows, files } = db.transaction(() => {
    const rows = db.query(sql).all(...args) as MessageRow[];
    const files = rows.flatMap((m) => wipe(db, m, gone, both));
    also(rows);
    return { rows, files };
  }).immediate();
  removeBytes(files, dir);
  return rows.length;
}
const ONE = "SELECT * FROM messages WHERE device = ? AND mine = ? AND id = ? AND gone = 0";

/**
 * The owner deletes a message. `both` (own ones only): over there too. Else only here: they keep it and are not told; one that never left
 * is not sent. Throws no-message.
 */
export function deleteMessage(db: Database, device: string, id: string, o: { mine: boolean; both?: boolean }, dir = appDir()): { both: boolean } {
  const both = o.mine && o.both === true;
  const n = wipeAll(db, 1, dir, ONE, [device, o.mine ? 1 : 0, id], (rows) => { if (both && rows.length) queueControl(db, device, { t: "delete", id }); }, both);
  if (n === 0) throw noMessage();
  return { both };
}

/**
 * The other side deleted its message `id`. When it never arrived, an empty row keeps it from showing up later; the newest MARKS_MAX of
 * those are kept per contact, so a flood of made-up ids can't fill the disk.
 */
export function applyDelete(db: Database, device: string, id: string, now: number, dir = appDir()): void {
  wipeAll(db, 1, dir, ONE, [device, 0, id], () => {
    const r = db.query("INSERT OR IGNORE INTO messages (device, mine, id, at, arrived, kind, told, read_at, gone) VALUES (?, 0, ?, 0, ?, 'mark', 'read', ?, 2)").run(device, id, now, now);
    if (r.changes) db.query("DELETE FROM messages WHERE device = ?1 AND kind = 'mark' AND seq NOT IN (SELECT seq FROM messages WHERE device = ?1 AND kind = 'mark' ORDER BY seq DESC LIMIT ?2)").run(device, MARKS_MAX);
  });
}

/** A database of an older layout, or its files, that people.schema.ts moved aside. */
const ASIDE_RE = /^(?:chat\.db|files)\.old-(\d+)$/;
const ASIDE_KEEP_MS = 7 * DAY_MS;

/** Removes what was moved aside; `before`: only what lies there at least since then. No page shows it, so the owner can't delete from it himself. */
function removeAside(dir: string, before = Infinity): void {
  const folder = peopleDir(dir);
  if (!refuseLink(folder)) return;
  for (const name of readdirSync(folder)) {
    const stamp = ASIDE_RE.exec(name)?.[1];
    if (stamp === undefined || Number(stamp) > before) continue;
    const path = join(folder, name);
    assertTestWriteSafe(path);
    rmSync(path, { recursive: true, force: true });
  }
}

/**
 * Deletes everything of a chat here: messages, files and names. Only the empty rows with their ids stay, and the mute and keep choices
 * for what comes later. A moved-aside database goes too, whole: it may hold this chat, and nothing "deleted" may stay on the disk. It
 * goes first, so an error there leaves the chat to be deleted again.
 */
export function deleteChat(db: Database, device: string, dir = appDir()): void {
  removeAside(dir);
  wipeAll(db, 2, dir, "SELECT * FROM messages WHERE device = ? AND gone < 2", [device], () => void db.query("UPDATE chats SET name = NULL, nickname = NULL WHERE device = ?").run(device));
}

/**
 * Deletes messages that have been here longer than their chat's keep days, here only. The time they arrived counts, never one from
 * outside. One that still waits to be sent stays, and so does one the owner has not read.
 */
function expireMessages(db: Database, now: number, dir: string): number {
  return wipeAll(db, 2, dir, `SELECT m.* FROM messages m JOIN chats c ON c.device = m.device
    WHERE c.keep > 0 AND m.gone < 2 AND m.arrived < ? - c.keep * ${DAY_MS} AND (m.gone = 1 OR (m.mine = 0 AND m.read_at IS NOT NULL) OR (m.mine = 1 AND m.state <> 'waiting'))`, [now]);
}

/** Removes files a crash left behind: without a row (it is always written before its file), or received ones that were given up. */
export function sweepFiles(db: Database, dir = appDir()): number {
  const folder = filesDir(dir);
  if (!refuseLink(folder)) return 0;
  const left = readdirSync(folder).filter((name) => {
    const r = FILE_ID_RE.test(name) ? fileRow(db, name) : undefined;
    return r === null || (r?.mine === 0 && (r.state === "broken" || r.state === "cancelled"));
  });
  removeBytes(left, dir);
  return left.length;
}

/** Run at the start and once an hour, after the inbox was read: a waiting message may still need an old key. */
export function prunePeople(db: Database, now: number, dir = appDir()): { messages: number; files: number; keys: number } {
  const messages = expireMessages(db, now, dir);
  dropDetached(db, now, dir);
  db.query("DELETE FROM files WHERE state IN ('staged', 'uploading') AND at <= ?").run(now - STAGED_KEEP_MS);
  db.query("DELETE FROM sent WHERE at <= ? OR at > ?").run(now - DAY_MS, now);
  removeAside(dir, now - ASIDE_KEEP_MS);
  return { messages, files: sweepFiles(db, dir), keys: pruneOwnKeys(db, now) };
}
