import type { Database } from "bun:sqlite";
import { TRASH_KEEP_DAYS } from "./config.ts";
import { whereOf } from "./items.query.ts";
import { assertNotMerged } from "./items.merge.ts";
import { writeAudit, writeAuditMany } from "./triage.audit.ts";
import type { BulkAction, ItemFilter, ItemPatch } from "./validate.items.ts";
import type { Status } from "./validate.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Which rows an update touches: an SQL condition and its arguments. */
type Selector = { sql: string; args: (string | number)[] };

const byIds = (ids: number[]): Selector => ({ sql: `id IN (${ids.map(() => "?").join(",")})`, args: ids });

/**
 * One UPDATE that moves the selected rows to `status`. Trashing remembers the status it came from (`trashed_from`) and keeps
 * the claim; leaving the trash clears both; new, done and spam release any claim; claimed keeps or sets one. Returns rows changed.
 */
function setStatus(db: Database, sel: Selector, status: Status, now: number): number {
  const trash = status === "trashed";
  const sql = `UPDATE feedback SET
    trashed_from = ${trash ? "CASE WHEN status = 'trashed' THEN trashed_from ELSE status END" : "NULL"},
    trashed_at = ${trash ? "CASE WHEN status = 'trashed' THEN trashed_at ELSE ? END" : "NULL"},
    claimed_by = ${trash ? "claimed_by" : status === "claimed" ? "COALESCE(claimed_by, 'admin')" : "NULL"},
    claimed_at = ${trash ? "claimed_at" : status === "claimed" ? "COALESCE(claimed_at, ?)" : "NULL"},
    status = ?, updated_at = ? WHERE ${sel.sql}`;
  const args = [...(trash ? [now] : status === "claimed" ? [now] : []), status, now, ...sel.args];
  return db.query(sql).run(...args).changes;
}

/** Audits the spam items among `ids` that are about to leave spam (the admin undoing the guess). Call before the status update. */
function auditSpamUndo(db: Database, ids: number[], status: Status, now: number): void {
  if (status === "spam" || status === "trashed") return;
  const sel = byIds(ids);
  const spam = (db.query(`SELECT id FROM feedback WHERE status = 'spam' AND ${sel.sql}`).all(...sel.args) as { id: number }[]).map((r) => r.id);
  writeAuditMany(db, "admin", spam, "spam-undo", { status }, now);
}

/** Edits an item: any of title, body, kind, note, labels, category, priority, assignedTo and status, in one transaction. Returns false for an unknown id. */
export function patchItem(db: Database, id: number, p: ItemPatch, now = Date.now()): boolean {
  return db.transaction(() => {
    if (!db.query("SELECT 1 FROM feedback WHERE id = ?").get(id)) return false;
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    for (const [col, v] of [["title", p.title], ["body", p.body], ["kind", p.kind], ["note", p.note]] as const) if (v !== undefined) { sets.push(`${col} = ?`); args.push(v); }
    if (p.labels) { sets.push("labels = ?"); args.push(JSON.stringify(p.labels)); }
    const triage = ([["category", p.category], ["priority", p.priority], ["assigned_to", p.assignedTo]] as const).filter(([, v]) => v !== undefined);
    for (const [col, v] of triage) { sets.push(`${col} = ?`); args.push(v ?? null); }
    if (sets.length) db.query(`UPDATE feedback SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now, id);
    if (triage.length) writeAudit(db, "admin", id, "edit", Object.fromEntries(triage), now);
    if (p.status) {
      if (p.status !== "trashed") assertNotMerged(db, [id]);
      auditSpamUndo(db, [id], p.status, now);
      setStatus(db, byIds([id]), p.status, now);
    }
    return true;
  })();
}

/** Puts trashed items back where they were (their `trashed_from`, else new). Returns how many were restored. */
export function restoreItems(db: Database, ids: number[], now = Date.now()): number {
  const sel = byIds(ids);
  assertNotMerged(db, ids);
  return db.query(`UPDATE feedback SET status = COALESCE(trashed_from, 'new'), trashed_from = NULL, trashed_at = NULL, updated_at = ? WHERE status = 'trashed' AND ${sel.sql}`)
    .run(now, ...sel.args).changes;
}

/** Runs one bulk action as a single statement; `affected` counts the rows it changed. delete-forever only takes trashed items. */
export function bulkItems(db: Database, b: BulkAction, now = Date.now()): number {
  const sel = byIds(b.ids);
  switch (b.action) {
    case "status": return db.transaction(() => {
      if (b.status !== "trashed") assertNotMerged(db, b.ids);
      auditSpamUndo(db, b.ids, b.status, now);
      return setStatus(db, sel, b.status, now);
    })();
    case "trash": return setStatus(db, { sql: `status <> 'trashed' AND ${sel.sql}`, args: sel.args }, "trashed", now);
    case "restore": return restoreItems(db, b.ids, now);
    case "delete-forever": return db.query(`DELETE FROM feedback WHERE status = 'trashed' AND ${sel.sql}`).run(...sel.args).changes;
    case "label":
      return b.remove
        ? db.query(`UPDATE feedback SET labels = (SELECT json_group_array(value) FROM json_each(feedback.labels) WHERE value <> ?), updated_at = ?
            WHERE ${sel.sql} AND EXISTS (SELECT 1 FROM json_each(feedback.labels) WHERE value = ?)`).run(b.label, now, ...sel.args, b.label).changes
        : db.query(`UPDATE feedback SET labels = json_insert(labels, '$[#]', ?), updated_at = ?
            WHERE ${sel.sql} AND NOT EXISTS (SELECT 1 FROM json_each(feedback.labels) WHERE value = ?)`).run(b.label, now, ...sel.args, b.label).changes;
  }
}

/** Trashes every non-trashed item matching the filter (never deletes). Returns how many. */
export function trashMatches(db: Database, f: ItemFilter, now = Date.now()): number {
  const w = whereOf(f, now);
  return setStatus(db, w, "trashed", now);
}

/** Deletes items trashed more than TRASH_KEEP_DAYS ago, with their occurrences and comments. Returns how many. */
export function purgeTrash(db: Database, now = Date.now()): number {
  return db.query("DELETE FROM feedback WHERE status = 'trashed' AND trashed_at IS NOT NULL AND trashed_at < ?").run(now - TRASH_KEEP_DAYS * DAY_MS).changes;
}
