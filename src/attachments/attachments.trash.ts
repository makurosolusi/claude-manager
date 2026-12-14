import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { attachmentsDb, blobPath, blobsDir } from "./attachments.store.ts";
import { SHA256_KEY } from "./attachments.types.ts";

// A chat's images follow it through Delete: `trashAttachments` moves its rows to `trashed_attachments` under the trash batch,
// `restoreAttachments` moves them back, and `purgeAttachments` (the batch is removed for good) drops them and then deletes each
// blob that no live or trashed row still names (refcount by sha: a blob can be shared by other messages and chats).

const COLS = "uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at";

/** Moves the rows of the given sessions into the trash under `batch`; returns how many moved. */
export function trashAttachments(sessions: readonly string[], batch: string, db = attachmentsDb()): number {
  const ids = JSON.stringify(sessions);
  return db.transaction(() => {
    db.query(`INSERT OR REPLACE INTO trashed_attachments (batch, ${COLS}) SELECT ?, ${COLS} FROM message_attachments WHERE session_id IN (SELECT value FROM json_each(?))`).run(batch, ids);
    return db.query("DELETE FROM message_attachments WHERE session_id IN (SELECT value FROM json_each(?))").run(ids).changes;
  })();
}

/** Brings a batch's rows back to the live table; returns how many came back. */
export function restoreAttachments(batch: string, db = attachmentsDb()): number {
  return db.transaction(() => {
    db.query(`INSERT OR IGNORE INTO message_attachments (${COLS}) SELECT ${COLS} FROM trashed_attachments WHERE batch = ?`).run(batch);
    return db.query("DELETE FROM trashed_attachments WHERE batch = ?").run(batch).changes;
  })();
}

/** Drops a purged batch's rows and deletes the blobs no other row references; returns how many blobs went. */
export function purgeAttachments(batch: string, db = attachmentsDb()): number {
  const orphans = db.transaction(() => {
    const shas = db.query<{ sha: string }, [string]>("SELECT DISTINCT sha FROM trashed_attachments WHERE batch = ?").all(batch).map((r) => r.sha);
    db.query("DELETE FROM trashed_attachments WHERE batch = ?").run(batch);
    return shas.filter((sha) => refs(sha, db) === 0);
  })();
  // Re-checked right before each delete: the host may have sent the same image again since (it skips writing a blob that exists).
  const gone = orphans.filter((sha) => refs(sha, db) === 0);
  for (const sha of gone) rmSync(blobPath(sha), { force: true });
  return gone.length;
}

/** Rows, live or trashed, that name the blob. */
const refs = (sha: string, db = attachmentsDb()): number =>
  db.query<{ n: number }, [string, string]>("SELECT (SELECT COUNT(*) FROM message_attachments WHERE sha = ?) + (SELECT COUNT(*) FROM trashed_attachments WHERE sha = ?) AS n").get(sha, sha)!.n;

/**
 * Deletes blobs no row names that are older than `graceMs` (a send that failed after storing its images drops its rows, not the
 * shared blob), and leftover temp files of a crashed write. The grace keeps a blob a send is about to record. Returns how many went.
 */
export function sweepOrphanBlobs(log: (m: string) => void, graceMs: number, now = Date.now()): number {
  let names: string[];
  try {
    names = readdirSync(blobsDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0; // nothing stored yet
    log(`attachments: cannot list the blob store: ${(err as Error).message}`);
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    try {
      const file = join(blobsDir(), name);
      if (now - statSync(file).mtimeMs <= graceMs) continue;
      if (name.endsWith(".tmp") || (SHA256_KEY.test(name) && refs(name) === 0)) {
        rmSync(file, { force: true });
        removed++;
      }
    } catch (err) {
      log(`attachments: cannot sweep blob ${name}: ${(err as Error).message}`);
    }
  }
  return removed;
}

/** True when a live message still names the blob (a trashed chat's images are not served until it is restored). */
export const isLiveBlob = (sha: string, db = attachmentsDb()): boolean =>
  db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM message_attachments WHERE sha = ?").get(sha)!.n > 0;
