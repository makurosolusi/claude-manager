import type { Database } from "bun:sqlite";
import { assertNotMerged } from "./items.merge.ts";
import { triageNew } from "./triage.apply.ts";
import type { NewFeedback, Status } from "./validate.ts";

/** Items in these states still collect duplicates (within the same project). */
const OPEN = "('new','claimed')";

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
  project: string;
  machine: string;
  labels: string[];
  claimed_by: string | null;
}
const COLS = "id, kind, title, body, cm_version, os, device, status, note, count, created_at, updated_at, project, machine, labels, claimed_by";
type RawRow = Omit<FeedbackRow, "labels"> & { labels: string };
const toRow = (r: RawRow): FeedbackRow => ({ ...r, labels: JSON.parse(r.labels) as string[] });

/** Who sent a report: `scope` keeps retries idempotent (legacy device name, else a hash of sender or address). */
export interface Sender { scope: string; machine: string; senderHash: string; ipHash: string }

/** The result of an earlier post with this client id from this scope, or null. */
export function findByClientId(db: Database, scope: string, clientId: string | null): { id: number; duplicate: boolean } | null {
  if (!clientId) return null;
  const item = db.query("SELECT id FROM feedback WHERE device = ? AND client_id = ?").get(scope, clientId) as { id: number } | null;
  if (item) return { id: item.id, duplicate: false };
  const occ = db.query("SELECT feedback_id FROM occurrence WHERE device = ? AND client_id = ?").get(scope, clientId) as { feedback_id: number } | null;
  return occ ? { id: occ.feedback_id, duplicate: true } : null;
}

/** Stores a report, or counts it on the open item of the same project with the same fingerprint. A repeated client id changes nothing. */
export function addFeedback(db: Database, f: NewFeedback, who: Sender, now = Date.now()): { id: number; duplicate: boolean } {
  return db.transaction(() => {
    const again = findByClientId(db, who.scope, f.clientId);
    if (again) return again;
    if (f.projectName && f.project) db.query("INSERT OR IGNORE INTO project_info (project, name, created_at) VALUES (?,?,?)").run(f.project, f.projectName, now);
    const open = db.query(`SELECT id FROM feedback WHERE fingerprint = ? AND project = ? AND status IN ${OPEN} ORDER BY id DESC LIMIT 1`).get(f.fingerprint, f.project) as { id: number } | null;
    if (open) {
      db.query("UPDATE feedback SET count = count + 1, updated_at = ? WHERE id = ?").run(now, open.id);
      db.query("INSERT INTO occurrence (feedback_id, body, cm_version, os, device, client_id, created_at) VALUES (?,?,?,?,?,?,?)").run(open.id, f.body, f.cmVersion, f.os, who.scope, f.clientId, now);
      return { id: open.id, duplicate: true };
    }
    const r = db.query("INSERT INTO feedback (kind, title, body, cm_version, os, device, fingerprint, client_id, project, machine, sender_hash, ip_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(f.kind, f.title, f.body, f.cmVersion, f.os, who.scope, f.fingerprint, f.clientId, f.project, who.machine, who.senderHash, who.ipHash, now, now);
    const id = Number(r.lastInsertRowid);
    // Triage is a nicety: if it fails, its writes roll back with its own savepoint (a nested transaction) and the report stays a plain new item.
    try {
      db.transaction(() => triageNew(db, id, f, who.ipHash, now))();
    } catch (e) {
      console.warn(`triage failed for item ${id}, kept as new: ${e instanceof Error ? `${e.name}: ${e.message}` : "unknown error"}`);
    }
    return { id, duplicate: false };
  })();
}

export interface ListQuery { status?: Status; since?: number; before?: number; limit: number }

/** Newest first. `before` is an id cursor for the next page. Admin and page view: every project. */
export function listFeedback(db: Database, q: ListQuery): FeedbackRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.status) { where.push("status = ?"); args.push(q.status); }
  if (q.since !== undefined) { where.push("updated_at >= ?"); args.push(q.since); }
  if (q.before !== undefined) { where.push("id < ?"); args.push(q.before); }
  const sql = `SELECT ${COLS} FROM feedback ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
  return (db.query(sql).all(...args, q.limit) as RawRow[]).map(toRow);
}

/** One item for the admin, with occurrences and the sender and address hashes (used to block). */
export function getFeedback(db: Database, id: number) {
  const item = db.query(`SELECT ${COLS}, sender_hash, ip_hash FROM feedback WHERE id = ?`).get(id) as (RawRow & { sender_hash: string; ip_hash: string }) | null;
  if (!item) return null;
  const { sender_hash, ip_hash, ...rest } = item;
  const occurrences = db.query("SELECT body, cm_version, os, device, created_at FROM occurrence WHERE feedback_id = ? ORDER BY id").all(id);
  return { ...toRow(rest), sender_hash, ip_hash, occurrences };
}

/** Sets status and note (admin). A claimed item keeps or gets a claimer; any other status clears the claim. Returns false for an unknown id. */
export function updateFeedback(db: Database, id: number, p: { status: Status; label: string | null; note: string | null }, now = Date.now()): boolean {
  return db.transaction(() => {
    const row = db.query("SELECT labels FROM feedback WHERE id = ?").get(id) as { labels: string } | null;
    if (!row) return false;
    if (p.status !== "trashed") assertNotMerged(db, [id]);
    const labels = JSON.parse(row.labels) as string[];
    if (p.label && !labels.includes(p.label)) labels.push(p.label);
    const claimed = p.status === "claimed";
    db.query(`UPDATE feedback SET status = ?, note = COALESCE(?, note), labels = ?, updated_at = ?,
      claimed_by = ${claimed ? "COALESCE(claimed_by, 'admin')" : "NULL"}, claimed_at = ${claimed ? "COALESCE(claimed_at, ?)" : "NULL"},
      trashed_at = ${p.status === "trashed" ? "?" : "NULL"} WHERE id = ?`)
      .run(...[p.status, p.note, JSON.stringify(labels), now, ...(claimed ? [now] : []), ...(p.status === "trashed" ? [now] : []), id]);
    return true;
  })();
}
