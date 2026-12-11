import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { NewFeedback, Status } from "./validate.ts";

/** Each entry runs once, in order; its index + 1 is stored in `PRAGMA user_version`. Append only, never edit. */
const MIGRATIONS = [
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
];

/** Items in these states still collect duplicates; accepted work is open until done. */
const OPEN = "('new','accepted')";

export interface FeedbackRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  cm_version: string;
  os: string;
  device: string;
  status: string;
  note: string | null;
  count: number;
  created_at: number;
  updated_at: number;
}
const COLS = "id, kind, title, body, cm_version, os, device, status, note, count, created_at, updated_at";

/** Opens `<dataDir>/feedback.db` (WAL) and applies pending migrations. */
export function openDb(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "feedback.db"));
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.run(MIGRATIONS[v]!);
      db.run(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  return db;
}

/** Stores a report, or counts it on the open item with the same fingerprint. */
export function addFeedback(db: Database, f: NewFeedback, device: string, now = Date.now()): { id: number; duplicate: boolean } {
  return db.transaction(() => {
    const open = db.query(`SELECT id FROM feedback WHERE fingerprint = ? AND status IN ${OPEN} ORDER BY id DESC LIMIT 1`).get(f.fingerprint) as { id: number } | null;
    if (open) {
      db.query("UPDATE feedback SET count = count + 1, updated_at = ? WHERE id = ?").run(now, open.id);
      db.query("INSERT INTO occurrence (feedback_id, body, cm_version, os, device, created_at) VALUES (?,?,?,?,?,?)").run(open.id, f.body, f.cmVersion, f.os, device, now);
      return { id: open.id, duplicate: true };
    }
    const r = db.query("INSERT INTO feedback (kind, title, body, cm_version, os, device, fingerprint, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(f.kind, f.title, f.body, f.cmVersion, f.os, device, f.fingerprint, now, now);
    return { id: Number(r.lastInsertRowid), duplicate: false };
  })();
}

export interface ListQuery { status?: Status; since?: number; before?: number; limit: number }

/** Newest first. `before` is an id cursor for the next page. */
export function listFeedback(db: Database, q: ListQuery): FeedbackRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.status) { where.push("status = ?"); args.push(q.status); }
  if (q.since !== undefined) { where.push("updated_at >= ?"); args.push(q.since); }
  if (q.before !== undefined) { where.push("id < ?"); args.push(q.before); }
  const sql = `SELECT ${COLS} FROM feedback ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
  return db.query(sql).all(...args, q.limit) as FeedbackRow[];
}

export function getFeedback(db: Database, id: number) {
  const item = db.query(`SELECT ${COLS} FROM feedback WHERE id = ?`).get(id) as FeedbackRow | null;
  if (!item) return null;
  const occurrences = db.query("SELECT body, cm_version, os, device, created_at FROM occurrence WHERE feedback_id = ? ORDER BY id").all(id);
  return { ...item, occurrences };
}

/** Returns false when the id does not exist. */
export function updateFeedback(db: Database, id: number, status: Status, note: string | null, now = Date.now()): boolean {
  const r = db.query("UPDATE feedback SET status = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ?").run(status, note, now, id);
  return r.changes > 0;
}
