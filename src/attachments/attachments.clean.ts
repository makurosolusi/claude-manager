import { existsSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { UPLOAD_TTL_MS } from "../host/chat.attachments.ts";
import { purgeTrash } from "../server/workspace.chats.trash.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { DELETED_KEEP_DAYS, purgeDeletedBefore } from "./attachments.delete.ts";
import { dueOrphans, markOrphans, removeOrphansBefore } from "./attachments.orphans.ts";
import { presentSessions } from "./attachments.present.ts";
import { attachmentsDb, attachmentsDir, blobPath } from "./attachments.store.ts";
import { sweepThumbs } from "./attachments.thumbs.ts";
import { sweepOrphanBlobs } from "./attachments.trash.ts";
import { heldByTrashedChats, unreferencedBlobs } from "./attachments.usage.ts";
import { ORPHAN_KEEP_DAYS, type CleanEntry, type CleanPreview, type CleanReason, type CleanResult } from "./storage.types.ts";

// The one place stored chat images are removed for good: the owner's clean (Machine page, `storage clean`) and the host's
// storage tick. A clean never touches a chat in the trash; the tick purges only batches past the standard TRASH_KEEP_DAYS
// (workspace.chats.trash.ts). Both run under one lock file, every step is idempotent (ages come from stored times, so a run after downtime
// catches up), and a file goes only when no row names it, checked right before it is removed (attachments.trash.ts freeBlobs).

const DAY_MS = 86_400_000;
/** Largest "older than" a clean accepts (about ten years). */
export const CLEAN_MAX_DAYS = 3650;
/** Most entries a clean preview lists. */
export const PREVIEW_MAX = 100;
export const storageLockPath = (): string => join(attachmentsDir(), "storage.lock");

/**
 * What a clean removes: images you deleted (`"trash"`), or also orphaned and unreferenced ones (`"all"`), at least `olderThanDays`
 * old. An orphan also waits ORPHAN_KEEP_DAYS from its first mark. Never a chat in the trash: its transcript and images go only when
 * the chat trash purges it (after TRASH_KEEP_DAYS, or from the chat trash).
 */
export interface CleanOptions { olderThanDays: number; scope: "all" | "trash" }

function checkOptions(o: CleanOptions): void {
  if (!Number.isInteger(o.olderThanDays) || o.olderThanDays < 0 || o.olderThanDays > CLEAN_MAX_DAYS) {
    throw new CliError(`olderThanDays: expected a whole number from 0 to ${CLEAN_MAX_DAYS}, got ${o.olderThanDays}`, 1, "invalid");
  }
  if (o.scope !== "all" && o.scope !== "trash") throw new CliError(`scope: expected all or trash, got ${String(o.scope)}`, 1, "invalid");
}

type Candidate = { sha: string; bytes: number; reason: CleanReason; since: number };

/** The two cuts of a clean: what was deleted before `cut` goes; an orphan goes once marked before `orphanCut` too. */
const cutsOf = (o: CleanOptions, now: number) => {
  const cut = now - o.olderThanDays * DAY_MS;
  return { cut, orphanCut: Math.min(cut, now - ORPHAN_KEEP_DAYS * DAY_MS) };
};

/** Every file a clean would remove (each once, oldest first), and how many candidates a row that stays still names. */
function candidates(o: CleanOptions, now: number, log: (m: string) => void, db = attachmentsDb()): { freed: Candidate[]; keptReferenced: number } {
  const { cut, orphanCut } = cutsOf(o, now);
  const deleted = db.query<{ sha: string; bytes: number; since: number; batch: string }, [number]>(`SELECT t.sha, t.bytes, d.deleted_at AS since, d.batch FROM deleted_attachments d
    JOIN trashed_rows t ON t.batch = d.batch AND t.uuid = d.uuid AND t.idx = d.idx WHERE d.purged_at IS NULL AND d.deleted_at < ?`).all(cut);
  const found = deleted.map((r): Candidate => ({ sha: r.sha, bytes: r.bytes, reason: "deleted", since: r.since }));
  const orphans = o.scope === "all" ? dueOrphans(orphanCut, presentSessions(log), db) : [];
  found.push(...orphans.map((r): Candidate => ({ sha: r.sha, bytes: r.bytes, reason: "orphan", since: r.since })));
  if (o.scope === "all") {
    const before = Math.min(cut, now - UPLOAD_TTL_MS); // a blob a send is about to record keeps the upload's grace
    found.push(...unreferencedBlobs(db).filter((b) => b.mtimeMs < before) /* as sweepOrphanBlobs */.map((b): Candidate => ({ sha: b.sha, bytes: b.bytes, reason: "unreferenced", since: b.mtimeMs })));
  }
  const batches = JSON.stringify([...new Set(deleted.map((r) => r.batch))]);
  const gone = JSON.stringify(orphans.map((r) => [r.uuid, r.idx]));
  const kept = new Set(db.query<{ sha: string }, [string, string, string]>(`SELECT sha FROM message_attachments
    WHERE (uuid, idx) NOT IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))
    UNION SELECT sha FROM trashed_rows WHERE batch NOT IN (SELECT value FROM json_each(?))
    UNION SELECT sha FROM trashed_attachments WHERE batch NOT IN (SELECT value FROM json_each(?))`).all(gone, batches, batches).map((r) => r.sha));
  const once = new Map<string, Candidate>();
  for (const c of found) if (!once.has(c.sha)) once.set(c.sha, c);
  const freed = [...once.values()].filter((c) => !kept.has(c.sha)).sort((a, b) => a.since - b.since || (a.sha < b.sha ? -1 : 1));
  return { freed, keptReferenced: once.size - freed.length };
}

/** What a clean with these options would remove now (the list capped at PREVIEW_MAX); changes nothing. */
export function cleanPlan(o: CleanOptions, now = Date.now(), log: (m: string) => void = console.warn): CleanPreview {
  checkOptions(o);
  const { freed, keptReferenced } = candidates(o, now, log);
  const items: CleanEntry[] = freed.slice(0, PREVIEW_MAX).map(({ sha, bytes, reason, since }) => ({ sha, bytes, reason, since }));
  return {
    olderThanDays: o.olderThanDays, scope: o.scope, count: freed.length, bytes: freed.reduce((s, c) => s + c.bytes, 0), items, more: freed.length > PREVIEW_MAX,
    keptReferenced, heldByTrashedChats: heldByTrashedChats(),
  };
}

/** Runs `fn` holding the storage lock; 423 ("locked") at once when another clean or tick holds it. */
async function underStorageLock<T>(fn: () => T | Promise<T>): Promise<T> {
  let entered = false;
  try {
    return await withFileLock(storageLockPath(), async () => { entered = true; return fn(); }, { timeoutMs: 0 });
  } catch (err) {
    if (!entered && err instanceof CliError && err.reason === "conflict") throw new CliError("a storage clean is already running; try again in a minute", 1, "locked");
    throw err;
  }
}

/** Removes the orphans marked at or before `cut`, after marking afresh; nothing when the projects folder is unreadable or the mass guard trips. */
function sweepOrphans(cut: number, now: number, log: (m: string) => void) {
  const present = presentSessions(log);
  const marks = markOrphans(present, log, now);
  return present && !marks.skipped ? removeOrphansBefore(cut, present) : { files: 0, bytes: 0 };
}

/** Removes what `cleanPlan` lists (re-checked as it goes), under the storage lock; the owner's alone (the caller checks). */
export async function runClean(o: CleanOptions, x: { now?: number; log?: (m: string) => void } = {}): Promise<CleanResult> {
  checkOptions(o);
  const now = x.now ?? Date.now();
  const log = x.log ?? console.warn;
  return underStorageLock(() => {
    const { cut, orphanCut } = cutsOf(o, now);
    const { freed, keptReferenced } = candidates(o, now, log);
    purgeDeletedBefore(cut, now);
    if (o.scope === "all") {
      sweepOrphans(orphanCut, now, log);
      sweepOrphanBlobs(log, now - Math.min(cut, now - UPLOAD_TTL_MS), now);
    }
    sweepThumbs(log, now);
    const removed = freed.filter((c) => !existsSync(blobPath(c.sha)));
    return { removed: { files: removed.length, bytes: removed.reduce((s, c) => s + c.bytes, 0) }, keptReferenced };
  });
}

/** What one storage tick removed, per step (null: the step failed and was logged). */
export interface TickResult { trash: number | null; deleted: number | null; orphans: number | null; thumbs: number | null; skipped?: string }

/**
 * The host's storage tick: purges chat trash batches past the standard TRASH_KEEP_DAYS (the owner's automatic 30-day purge;
 * never a shorter keep), deleted images past their keep time, marks orphans and removes those marked ORPHAN_KEEP_DAYS ago, and
 * drops thumbnails of removed images. Each step on its own: one that fails is logged, the rest run.
 */
export async function storageTick(log: (m: string) => void, now = Date.now()): Promise<TickResult> {
  const step = (what: string, fn: () => number): number | null => {
    try {
      return fn();
    } catch (err) {
      log(`storage tick: ${what} failed, the next tick retries: ${(err as Error).message}`);
      return null;
    }
  };
  try {
    return await underStorageLock(() => ({
      trash: step("emptying chat trash older than its keep time", () => purgeTrash(new Date(now))),
      deleted: step("removing deleted images", () => purgeDeletedBefore(now - DELETED_KEEP_DAYS * DAY_MS, now).files),
      orphans: step("removing orphaned images", () => sweepOrphans(now - ORPHAN_KEEP_DAYS * DAY_MS, now, log).files),
      thumbs: step("sweeping thumbnails", () => sweepThumbs(log, now)),
    }));
  } catch (err) {
    const why = err instanceof CliError && err.reason === "locked" ? "a storage clean is running" : (err as Error).message;
    log(`storage tick skipped: ${why}`);
    return { trash: null, deleted: null, orphans: null, thumbs: null, skipped: why };
  }
}
