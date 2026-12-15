import { CliError } from "../cli.error.ts";
import { attachmentsDb, blobSize } from "./attachments.store.ts";
import { freeBlobs, restoreAttachments } from "./attachments.trash.ts";
import { MISSING, type AttachmentRef } from "./attachments.types.ts";
import type { DeleteResult, FileTotals } from "./storage.types.ts";

// Delete of single images (the Files card): an image belongs to its message, so it leaves every chat that shows that message.
// Its rows wait in trashed_rows under an image batch, the same table a chat's Delete uses, so `restoreAttachments` undoes it;
// a tombstone per image keeps the message from falling back to the transcript's copy. After DELETED_KEEP_DAYS the batch is
// purged, and a file goes only when no row (live or trashed) names it.

/** Days a deleted image can be restored before its file is removed (the chat trash's keep time). */
export const DELETED_KEEP_DAYS = 30;
/** Most images one Delete takes. */
export const DELETE_MAX = 100;
const DAY_MS = 86_400_000;
const COLS = "uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at";
const PICKED = "(uuid, idx) IN (SELECT json_extract(value, '$.uuid'), json_extract(value, '$.idx') FROM json_each($items))";

/** One image of a message (or a tool result): its message uuid (or tool call id) and its index. */
export interface ImageKey { uuid: string; idx: number }
/** A tombstone: what the message shows in place of a deleted image. */
export interface Tombstone { uuid: string; idx: number; batch: string; mime: string; name: string | null; bytes: number; deleted_at: number; purged_at: number | null; /** The file, while the batch can still restore it. */ sha: string | null }

/** `<compact ISO>-img-<8 random>`: sorts by time like a chat trash batch, and says it holds images. */
const imageBatch = (now: number): string => `${new Date(now).toISOString().replace(/[-:.]/g, "")}-img-${crypto.randomUUID().slice(0, 8)}`;

/**
 * Deletes the given images (1..DELETE_MAX) from every chat that shows them, in one transaction, as one batch (one Undo).
 * `dryRun` changes nothing and returns what a real run would: how many, what it frees once purged, how many other chats show them.
 */
export function deleteImages(items: readonly ImageKey[], o: { dryRun?: boolean; now?: number } = {}, db = attachmentsDb()): DeleteResult {
  if (!items.length || items.length > DELETE_MAX) throw new CliError(`delete: give 1 to ${DELETE_MAX} images, not ${items.length}`, 1, "invalid");
  const now = o.now ?? Date.now();
  const p = { items: JSON.stringify(items.map((i) => ({ uuid: i.uuid, idx: i.idx }))) };
  const rows = db.query<{ uuid: string; sha: string; bytes: number }, typeof p>(`SELECT uuid, sha, bytes FROM message_attachments WHERE ${PICKED}`).all(p);
  if (!rows.length) return { batch: null, deleted: 0, freesBytes: 0, otherChats: 0 };
  const others = db.query<{ n: number }, { sha: string } & typeof p>(`SELECT (SELECT COUNT(*) FROM message_attachments WHERE sha = $sha AND NOT ${PICKED})
    + (SELECT COUNT(*) FROM trashed_rows WHERE sha = $sha) AS n`);
  const sizes = new Map(rows.map((r) => [r.sha, r.bytes]));
  const freesBytes = [...sizes].filter(([sha]) => others.get({ sha, ...p })!.n === 0).reduce((sum, [, bytes]) => sum + bytes, 0);
  const chats = db.query<{ n: number }, [string]>("SELECT COUNT(DISTINCT session_id) AS n FROM attachment_links WHERE uuid IN (SELECT value FROM json_each(?))")
    .get(JSON.stringify([...new Set(rows.map((r) => r.uuid))]))!.n;
  const result = { deleted: rows.length, freesBytes, otherChats: Math.max(0, chats - 1) };
  if (o.dryRun) return { batch: null, ...result };
  const batch = imageBatch(now);
  db.transaction(() => {
    const q = { ...p, batch, now };
    db.query(`INSERT OR IGNORE INTO trashed_rows (batch, ${COLS}) SELECT $batch, ${COLS} FROM message_attachments WHERE ${PICKED}`).run({ ...p, batch });
    db.query(`INSERT OR IGNORE INTO trashed_attachments (batch, ${COLS}) SELECT $batch, ${COLS} FROM message_attachments WHERE ${PICKED}`).run({ ...p, batch }); // the mirror an older binary counts
    db.query(`INSERT OR REPLACE INTO deleted_attachments (uuid, idx, batch, manager_id, session_id, mime, name, bytes, deleted_at, purged_at)
      SELECT uuid, idx, $batch, manager_id, session_id, mime, name, bytes, $now, NULL FROM message_attachments WHERE ${PICKED}`).run(q);
    db.query(`DELETE FROM attachment_orphans WHERE ${PICKED}`).run(p);
    db.query(`DELETE FROM message_attachments WHERE ${PICKED}`).run(p);
  })();
  return { batch, ...result };
}

/** Brings back an image batch that is not purged yet; returns how many images came back. 404 when there is none. */
export function restoreDeleted(batch: string, db = attachmentsDb()): number {
  return db.transaction(() => {
    const open = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM deleted_attachments WHERE batch = ? AND purged_at IS NULL").get(batch)!.n;
    if (!open) throw new CliError(`restore ${batch}: no deleted images under that batch (already restored or removed for good)`, 1, "not_found");
    db.query("DELETE FROM deleted_attachments WHERE batch = ?").run(batch); // first: restoreAttachments treats this batch as a chat's once no tombstone holds it
    return restoreAttachments(batch, db);
  })();
}

/** Tombstones of the given messages, by uuid then index. */
export function tombstonesFor(uuids: readonly string[], db = attachmentsDb()): Map<string, Map<number, Tombstone>> {
  const out = new Map<string, Map<number, Tombstone>>();
  if (!uuids.length) return out;
  const rows = db.query<Tombstone, [string]>(`SELECT d.uuid, d.idx, d.batch, d.mime, d.name, d.bytes, d.deleted_at, d.purged_at, t.sha FROM deleted_attachments d
    LEFT JOIN trashed_rows t ON t.batch = d.batch AND t.uuid = d.uuid AND t.idx = d.idx WHERE d.uuid IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...new Set(uuids)]));
  for (const t of rows) out.set(t.uuid, (out.get(t.uuid) ?? new Map()).set(t.idx, t));
  return out;
}

/** What a message shows for a deleted image: the reason, and, until it is purged, its key (shown again after Restore without a reload) and the batch that restores it. */
export const refOfTombstone = (t: Tombstone): AttachmentRef => ({
  ...(t.purged_at === null && t.sha ? { key: t.sha } : {}), mime: t.mime, size: t.bytes, ...(t.name ? { name: t.name } : {}), missing: MISSING.deleted,
  ...(t.purged_at === null ? { deleted: { batch: t.batch, until: t.deleted_at + DELETED_KEEP_DAYS * DAY_MS } } : {}),
});

/** Removes, for good, the image batches deleted before `cut`: their trashed rows, then each file no row names. Tombstones stay, marked purged. */
export function purgeDeletedBefore(cut: number, now = Date.now(), db = attachmentsDb()): FileTotals {
  const batches = db.query<{ batch: string }, [number]>("SELECT DISTINCT batch FROM deleted_attachments WHERE purged_at IS NULL AND deleted_at < ?").all(cut).map((r) => r.batch);
  const shas = db.transaction(() => batches.flatMap((batch) => {
    const mine = db.query<{ sha: string }, [string]>("SELECT sha FROM trashed_rows WHERE batch = ?").all(batch).map((r) => r.sha);
    // The mirror row of an image goes once no other batch's trashed row backs it.
    db.query(`DELETE FROM trashed_attachments AS a WHERE EXISTS (SELECT 1 FROM trashed_rows t WHERE t.batch = $batch AND t.uuid = a.uuid AND t.idx = a.idx)
      AND NOT EXISTS (SELECT 1 FROM trashed_rows t WHERE t.batch <> $batch AND t.uuid = a.uuid AND t.idx = a.idx)`).run({ batch });
    db.query("DELETE FROM trashed_rows WHERE batch = ?").run(batch);
    db.query("UPDATE deleted_attachments SET purged_at = ? WHERE batch = ?").run(now, batch);
    return mine;
  }))();
  const sizes = new Map([...new Set(shas)].map((sha) => [sha, blobSize(sha)]));
  const gone = freeBlobs(sizes.keys(), db);
  return { files: gone.length, bytes: gone.reduce((sum, sha) => sum + (sizes.get(sha) ?? 0), 0) };
}
