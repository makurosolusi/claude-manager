import { rowSessions, type RowSession } from "./attachments.present.ts";
import { attachmentsDb, blobSize } from "./attachments.store.ts";
import { freeBlobs } from "./attachments.trash.ts";
import type { FileTotals } from "./storage.types.ts";

// Orphans: stored image rows whose chats are all gone from this computer without the chat trash (Claude Code's own transcript
// cleanup, `sessions forget`, the Machine page's transcript cleanup). Each storage tick marks them (`attachment_orphans.since`)
// and unmarks a row whose chat came back; a row marked for ORPHAN_KEEP_DAYS goes, then each file no row names.

/** Marking is skipped when more than this share of the chats with images would turn orphan in one tick (the Claude folder moved). */
export const ORPHAN_MASS_SHARE = 0.5;
/** The share check applies only from this many chats with images; below it the ORPHAN_KEEP_DAYS wait is the protection. */
export const ORPHAN_MASS_MIN_CHATS = 10;

/** What one marking pass did; `skipped` says why nothing was marked. */
export interface OrphanMarks { marked: number; unmarked: number; skipped: string | null }

const keyOf = (r: { uuid: string; idx: number }): string => JSON.stringify([r.uuid, r.idx]);
const KEYS = "(uuid, idx) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each($keys))";

/** Rows (by key) none of whose sessions is present, and whose message no trashed chat shows (restoring it needs the image). */
function orphanRows(rows: readonly RowSession[], present: ReadonlySet<string>): Map<string, RowSession[]> {
  const byRow = new Map<string, RowSession[]>();
  for (const r of rows) byRow.set(keyOf(r), [...(byRow.get(keyOf(r)) ?? []), r]);
  return new Map([...byRow].filter(([, shown]) => !shown.some((r) => r.held || present.has(r.session))));
}

/** Why marking must stop (a mass of chats turning orphan at once), or null. */
function massGuard(rows: readonly RowSession[], orphans: Map<string, RowSession[]>, db: ReturnType<typeof attachmentsDb>): string | null {
  const known = new Set(db.query<{ uuid: string; idx: number }, []>("SELECT uuid, idx FROM attachment_orphans").all().map(keyOf));
  const withImages = new Set(rows.map((r) => r.session));
  const turning = new Set([...orphans].filter(([key]) => !known.has(key)).flatMap(([, shown]) => shown.map((r) => r.session)));
  if (withImages.size < ORPHAN_MASS_MIN_CHATS || turning.size <= withImages.size * ORPHAN_MASS_SHARE) return null;
  return `${turning.size} of ${withImages.size} chats with images would turn orphan at once (did the Claude folder move?)`;
}

const UNREADABLE = "the Claude projects folder cannot be read";

/**
 * Marks every live row whose chats are all absent (keeping the first `since`) and unmarks the rest. `present` null (the
 * projects folder is unreadable) or a mass of new orphans marks nothing and changes nothing.
 */
export function markOrphans(present: ReadonlySet<string> | null, log: (m: string) => void, now = Date.now(), db = attachmentsDb()): OrphanMarks {
  if (!present) return { marked: 0, unmarked: 0, skipped: UNREADABLE };
  const rows = rowSessions(db);
  const orphans = orphanRows(rows, present);
  const why = massGuard(rows, orphans, db);
  if (why) {
    log(`attachments: orphan sweep skipped: ${why}`);
    return { marked: 0, unmarked: 0, skipped: why };
  }
  const keys = { keys: JSON.stringify([...orphans.keys()].map((k) => JSON.parse(k) as [string, number])) };
  return db.transaction(() => {
    const unmarked = db.query(`DELETE FROM attachment_orphans WHERE NOT ${KEYS}`).run(keys).changes;
    const marked = db.query(`INSERT OR IGNORE INTO attachment_orphans (uuid, idx, since) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), $now FROM json_each($keys)`)
      .run({ ...keys, now }).changes;
    return { marked, unmarked, skipped: null };
  })();
}

/** Marked rows (with their file) whose mark is at or before `cut`. */
export const orphansSince = (cut: number, db = attachmentsDb()): { uuid: string; idx: number; sha: string; bytes: number; since: number }[] =>
  db.query<{ uuid: string; idx: number; sha: string; bytes: number; since: number }, [number]>(`SELECT m.uuid, m.idx, m.sha, m.bytes, o.since
    FROM attachment_orphans o JOIN message_attachments m ON m.uuid = o.uuid AND m.idx = o.idx WHERE o.since <= ? ORDER BY o.since, m.uuid, m.idx`).all(cut);

/** Marked rows at or before `cut` that are still orphans in `present` (a chat may be back since the mark). */
const stillOrphans = (cut: number, present: ReadonlySet<string>, db: ReturnType<typeof attachmentsDb>) => {
  const still = orphanRows(rowSessions(db), present);
  return orphansSince(cut, db).filter((r) => still.has(keyOf(r)));
};

/**
 * What a mark-then-remove pass (`markOrphans`, then `removeOrphansBefore(cut)`) would remove, without writing: nothing when the
 * projects folder is unreadable or the mass guard trips; else the rows already marked at or before `cut` that are still orphans.
 */
export function dueOrphans(cut: number, present: ReadonlySet<string> | null, db = attachmentsDb()): ReturnType<typeof orphansSince> {
  if (!present) return [];
  const rows = rowSessions(db);
  return massGuard(rows, orphanRows(rows, present), db) ? [] : stillOrphans(cut, present, db);
}

/**
 * Removes the rows marked at or before `cut` that are still orphans in `present` (re-checked), then their messages' links once
 * no row of the message is left, then each file no row names.
 */
export function removeOrphansBefore(cut: number, present: ReadonlySet<string>, db = attachmentsDb()): FileTotals {
  const due = stillOrphans(cut, present, db);
  if (!due.length) return { files: 0, bytes: 0 };
  const keys = { keys: JSON.stringify(due.map((r) => [r.uuid, r.idx])) };
  db.transaction(() => {
    db.query(`DELETE FROM message_attachments WHERE ${KEYS}`).run(keys);
    db.query(`DELETE FROM attachment_orphans WHERE ${KEYS}`).run(keys);
    db.query(`DELETE FROM attachment_links WHERE uuid IN (SELECT json_extract(value, '$[0]') FROM json_each($keys))
      AND uuid NOT IN (SELECT uuid FROM message_attachments) AND uuid NOT IN (SELECT uuid FROM trashed_rows)`).run(keys);
  })();
  const sizes = new Map(due.map((r) => [r.sha, blobSize(r.sha)]));
  const gone = freeBlobs(sizes.keys(), db);
  return { files: gone.length, bytes: gone.reduce((sum, sha) => sum + (sizes.get(sha) ?? 0), 0) };
}
