import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { attachmentsDb, blobsDir, removeBlob } from "./attachments.store.ts";
import { SHA256_KEY } from "./attachments.types.ts";

// A chat's images follow it through Delete, by link (attachments.migrate.ts): `trashAttachments` moves the chats' links to
// `trashed_links` under the trash batch, and a row goes to `trashed_rows` only when no live chat links its message any more.
// `restoreAttachments` puts the links back with every row they show again, and `purgeAttachments` (the batch is removed for
// good) drops its links, then each trashed row no link names, then each blob no row names (a blob can be shared by messages).

const COLS = "uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at";
const IN_IDS = "IN (SELECT value FROM json_each($ids))";
const UNLINKED = (t: string) => `NOT EXISTS (SELECT 1 FROM attachment_links l WHERE l.uuid = ${t}.uuid)`;
/** Rows a Delete of single images trashed (attachments.delete.ts): their message stays linked, so only that batch's own restore or purge moves them. */
const IMAGE_BATCH = (t: string) => `${t}.batch IN (SELECT batch FROM deleted_attachments WHERE purged_at IS NULL)`;

/** Moves the given sessions' links into the trash under `batch`, and the rows no live chat links any more; returns how many rows moved. */
export function trashAttachments(sessions: readonly string[], batch: string, db = attachmentsDb()): number {
  const p = { ids: JSON.stringify(sessions), batch };
  return db.transaction(() => {
    db.query(`INSERT OR IGNORE INTO trashed_links (batch, uuid, session_id) SELECT $batch, uuid, session_id FROM attachment_links WHERE session_id ${IN_IDS}`).run(p);
    // A row an older binary recorded has no link: it goes by the session it was recorded under, as before.
    db.query(`INSERT OR IGNORE INTO trashed_links (batch, uuid, session_id) SELECT $batch, uuid, session_id FROM message_attachments m WHERE session_id ${IN_IDS} AND ${UNLINKED("m")}`).run(p);
    db.query(`DELETE FROM attachment_links WHERE session_id ${IN_IDS}`).run(p);
    const mine = "uuid IN (SELECT uuid FROM trashed_links WHERE batch = $batch)";
    db.query(`INSERT OR IGNORE INTO trashed_rows (batch, ${COLS}) SELECT $batch, ${COLS} FROM message_attachments m WHERE ${mine} AND ${UNLINKED("m")}`).run({ batch });
    db.query(`INSERT OR IGNORE INTO trashed_attachments (batch, ${COLS}) SELECT $batch, ${COLS} FROM message_attachments m WHERE ${mine} AND ${UNLINKED("m")}`).run({ batch }); // the mirror
    return db.query(`DELETE FROM message_attachments WHERE ${mine} AND ${UNLINKED("message_attachments")}`).run({ batch }).changes;
  })();
}

// trashed_attachments mirrors trashed_rows for an older binary (one row per image, keyed without the batch). A mirror row is
// dropped only once no trashed row of its image is left, and an older binary's own batch (no trashed row) restores from it.
const ROW_OF = (t: string, a: string) => `${t}.uuid = ${a}.uuid AND ${t}.idx = ${a}.idx`;
const UNBACKED = `NOT EXISTS (SELECT 1 FROM trashed_rows r WHERE ${ROW_OF("r", "a")})`;

/** Puts a batch's links back, with its rows and any trashed row those links show again (a later Delete may hold it); returns how many rows came back. */
export function restoreAttachments(batch: string, db = attachmentsDb()): number {
  return db.transaction(() => {
    db.query("INSERT OR IGNORE INTO attachment_links (uuid, session_id) SELECT uuid, session_id FROM trashed_links WHERE batch = ?").run(batch);
    const back = `batch = $batch OR (uuid IN (SELECT uuid FROM trashed_links WHERE batch = $batch) AND NOT ${IMAGE_BATCH("trashed_rows")})`;
    db.query(`INSERT OR IGNORE INTO message_attachments (${COLS}) SELECT ${COLS} FROM trashed_rows WHERE ${back} ORDER BY batch DESC`).run({ batch });
    const n = db.query(`DELETE FROM trashed_rows WHERE ${back}`).run({ batch }).changes;
    db.query("DELETE FROM trashed_links WHERE batch = ?").run(batch);
    db.query(`INSERT OR IGNORE INTO message_attachments (${COLS}) SELECT ${COLS} FROM trashed_attachments a WHERE batch = ? AND ${UNBACKED}`).run(batch);
    db.run(`DELETE FROM trashed_attachments AS a WHERE ${UNBACKED} AND EXISTS (SELECT 1 FROM message_attachments m WHERE ${ROW_OF("m", "a")})`);
    return n;
  })();
}

/** Drops a purged batch's links, then every trashed row no link names (and its mirror), then the blobs no row names; returns how many blobs went. */
export function purgeAttachments(batch: string, db = attachmentsDb()): number {
  const orphans = db.transaction(() => {
    db.query("DELETE FROM trashed_links WHERE batch = ?").run(batch);
    const dead = (t: string) => `${UNLINKED(t)} AND NOT EXISTS (SELECT 1 FROM trashed_links k WHERE k.uuid = ${t}.uuid) AND NOT ${IMAGE_BATCH(t)}`;
    const shas = db.query<{ sha: string }, [string]>(`SELECT sha FROM trashed_rows t WHERE ${dead("t")} UNION SELECT sha FROM trashed_attachments WHERE batch = ?`).all(batch).map((r) => r.sha);
    // A mirror goes when every trashed row of its image is dead, or it has none and is this batch's (an older binary's).
    db.query(`DELETE FROM trashed_attachments AS a WHERE (a.batch = $batch OR EXISTS (SELECT 1 FROM trashed_rows t WHERE ${ROW_OF("t", "a")} AND ${dead("t")}))
      AND NOT EXISTS (SELECT 1 FROM trashed_rows t WHERE ${ROW_OF("t", "a")} AND NOT (${dead("t")}))`).run({ batch });
    db.run(`DELETE FROM trashed_rows AS t WHERE ${dead("t")}`);
    return shas.filter((sha) => refs(sha, db) === 0);
  })();
  return freeBlobs(orphans, db).length;
}

/**
 * Removes each blob of `shas` (and its thumbnail) that no row names, re-checked right before each delete: the host may have
 * sent the same image again since (it skips writing a blob that exists). Returns the shas removed.
 */
export function freeBlobs(shas: Iterable<string>, db = attachmentsDb()): string[] {
  const gone = [...new Set(shas)].filter((sha) => refs(sha, db) === 0);
  for (const sha of gone) removeBlob(sha);
  return gone;
}

/** Rows, live or trashed (either trash table), that name the blob. */
const refs = (sha: string, db = attachmentsDb()): number =>
  db.query<{ n: number }, { sha: string }>(`SELECT (SELECT COUNT(*) FROM message_attachments WHERE sha = $sha) + (SELECT COUNT(*) FROM trashed_rows WHERE sha = $sha)
    + (SELECT COUNT(*) FROM trashed_attachments WHERE sha = $sha) AS n`).get({ sha })!.n;

/** Where a trashed blob is: the newest trash batch holding it and the chats (sessions) that showed it; null when none does. */
export function trashedWhere(sha: string, db = attachmentsDb()): { batch: string; sessions: string[] } | null {
  const hit = db.query<{ batch: string; uuid: string }, [string]>("SELECT batch, uuid FROM trashed_rows WHERE sha = ? ORDER BY batch DESC LIMIT 1").get(sha);
  if (!hit) { // a chat an older binary deleted: only the first trash table knows it
    const old = db.query<{ batch: string; session_id: string }, [string]>("SELECT batch, session_id FROM trashed_attachments WHERE sha = ? ORDER BY batch DESC LIMIT 1").get(sha);
    return old ? { batch: old.batch, sessions: [old.session_id] } : null;
  }
  const sessions = db.query<{ session_id: string }, [string, string]>("SELECT DISTINCT session_id FROM trashed_links WHERE uuid = ? AND batch = ? ORDER BY session_id").all(hit.uuid, hit.batch);
  return { batch: hit.batch, sessions: sessions.map((r) => r.session_id) };
}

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
      if (name.endsWith(".tmp")) rmSync(file, { force: true });
      else if (SHA256_KEY.test(name) && refs(name) === 0) removeBlob(name);
      else continue;
      removed++;
    } catch (err) {
      log(`attachments: cannot sweep blob ${name}: ${(err as Error).message}`);
    }
  }
  return removed;
}

/** True when a live message still names the blob (a trashed chat's images are not served until it is restored). */
export const isLiveBlob = (sha: string, db = attachmentsDb()): boolean =>
  db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM message_attachments WHERE sha = ?").get(sha)!.n > 0;
