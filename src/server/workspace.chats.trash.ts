import type { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appDir, claudeDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { purgeAttachments, restoreAttachments, trashAttachments } from "../attachments/attachments.trash.ts";
import { archiveSessions, forgetSessions, MANUAL_SQL } from "../db/sessions.archive.repository.ts";

// Delete of a Workspace chat. A chat is a row of claude-manager's database (`sessions`, ingested from Claude Code's transcript
// `~/.claude/projects/<project>/<id>.jsonl` plus the `<id>/` folder of its subagents), and, while open, a host manager. The
// transcript is never removed: it moves to `<app dir>/trash/chats/<batch>/` with a manifest, the database rows are forgotten
// (so sync does not read them back), and `restoreTrash` reverses both. Batches older than TRASH_KEEP_DAYS are purged on the next delete.

const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const BATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MANIFEST = "manifest.json";
const EXDEV = "EXDEV";
/** Trash batches older than this many days are removed for good. */
export const TRASH_KEEP_DAYS = 30;
const DAY_MS = 86_400_000;

export const trashRoot = (): string => join(appDir(), "trash", "chats");
const projectsDir = (): string => join(claudeDir(), "projects");

/** What a batch remembers: the sessions and, per moved entry, its path under the Claude projects dir. */
interface Manifest { v: 1; at: string; sessions: string[]; moved: string[]; /** archived_at of sessions archived by hand, so Undo keeps them archived. */ archived?: Record<string, string> }
export interface TrashResult { batch: string; trashed: string[]; skipped: { id: string; reason: string }[] }

/** Moves a file or folder; across filesystems (EXDEV) it copies then removes. */
function move(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== EXDEV) throw new Error(`move ${from} to ${to}: ${(err as Error).message}`, { cause: err });
    cpSync(from, to, { recursive: true, errorOnExist: true });
    rmSync(from, { recursive: true });
  }
}

/** Every `.jsonl` under `path` (the file itself, or a session folder's subagent transcripts). */
function jsonlUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return path.endsWith(".jsonl") ? [path] : [];
  return readdirSync(path, { withFileTypes: true }).flatMap((e) => jsonlUnder(join(path, e.name)));
}

/** Entries of a session under the projects dir, relative to it: `<project>/<id>.jsonl` and `<project>/<id>`. */
function transcriptEntries(id: string): string[] {
  const root = projectsDir();
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((dir) => [`${id}.jsonl`, id].map((n) => join(dir, n)).filter((rel) => existsSync(join(root, rel))));
}

/** Sync must read the transcripts again after a restore: forget their file rows so ingest starts over (the inode survives a rename). */
const forgetFileRows = (db: Database, paths: readonly string[]): void => {
  for (const p of paths) db.query("DELETE FROM files WHERE path = ?").run(p);
};

/** When a batch was deleted (ms): its manifest's time, or, if that is unreadable, its folder's. */
function batchTime(dir: string): number {
  const at = statSync(dir).mtimeMs;
  try {
    return Date.parse((JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest).at) || at;
  } catch (err) {
    console.warn(`trash: batch ${basename(dir)} has no readable manifest, so its folder's age decides when it is purged: ${(err as Error).message}`);
    return at;
  }
}

/** The trash batches with when each was deleted (ms); a batch whose folder cannot be read is logged and left out. */
export function trashBatches(): { batch: string; at: number }[] {
  const root = trashRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((batch) => {
    try {
      return [{ batch, at: batchTime(join(root, batch)) }];
    } catch (err) {
      console.warn(`trash: could not read batch ${batch}: ${(err as Error).message}`);
      return [];
    }
  });
}

/**
 * Removes trash batches deleted more than `keepDays` (default TRASH_KEEP_DAYS) ago; returns how many went. Safe to call from
 * the host's storage tick as well as from a Delete: each batch is purged on its own, and a second call finds nothing more.
 */
export function purgeTrash(now = new Date(), keepDays = TRASH_KEEP_DAYS): number {
  const cut = now.getTime() - keepDays * DAY_MS;
  let purged = 0;
  for (const { batch, at } of trashBatches()) {
    if (at > cut) continue;
    const dir = join(trashRoot(), batch);
    try {
      purgeAttachments(batch); // images first: a failed purge keeps the batch
      rmSync(dir, { recursive: true, force: true });
      purged++;
    } catch (err) {
      console.warn(`trash: could not purge ${dir}: ${(err as Error).message}`);
    }
  }
  return purged;
}

/** Where a trashed entry goes when a live one already sits at its place: beside it, with the batch in the name. */
const besideName = (rel: string, batch: string): string => {
  const tag = `.restored-${batch.slice(-8)}`;
  return rel.endsWith(".jsonl") ? `${rel.slice(0, -".jsonl".length)}${tag}.jsonl` : `${rel}${tag}`;
};

/** Why an id is skipped when it has no transcript: deleted already (a double click, another tab) or never on this computer. */
export const MISSING_REASON = "already deleted, or not on this computer";

/** When a session's transcript was last written (ms, newest of its files), or null when it has none on this computer. */
export function transcriptMtime(id: string): number | null {
  if (!SESSION_ID.test(id)) return null;
  const times = transcriptEntries(id).map((rel) => newestMtime(join(projectsDir(), rel)));
  return times.length ? Math.max(...times) : null;
}
const newestMtime = (path: string): number => Math.max(statSync(path).mtimeMs, ...jsonlUnder(path).map((f) => statSync(f).mtimeMs));

/**
 * Moves the sessions' transcripts to the trash and forgets them in the database, as one batch (one Undo). A session with no
 * transcript on disk is skipped, since forgetting it would lose its usage history for good. Throws (after moving the files
 * back) when the database step fails. Call it under withWriteLock; archive-then-forget is what `sessions forget` already requires.
 */
export function trashSessions(db: Database, ids: readonly string[], archiveEmpty: boolean, now = new Date()): TrashResult {
  purgeTrash(now);
  const skipped: TrashResult["skipped"] = [];
  const plan: { id: string; rels: string[] }[] = [];
  for (const id of ids) {
    if (!SESSION_ID.test(id)) { skipped.push({ id, reason: "not a session id" }); continue; }
    const rels = transcriptEntries(id);
    if (rels.length) plan.push({ id, rels }); else skipped.push({ id, reason: MISSING_REASON });
  }
  const batch = `${now.toISOString().replace(/[-:.]/g, "")}-${crypto.randomUUID().slice(0, 8)}`;
  if (!plan.length) return { batch, trashed: [], skipped };
  const dir = join(trashRoot(), batch);
  const manifest: Manifest = { v: 1, at: now.toISOString(), sessions: plan.map((p) => p.id), moved: plan.flatMap((p) => p.rels) };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 }); // first: a crash mid-move still says what went where
  const archived = db.query<{ id: string; archived_at: string }, Record<string, string>>(
    `SELECT id, archived_at FROM sessions WHERE id IN (SELECT value FROM json_each($ids)) AND ${MANUAL_SQL("sessions")}`,
  ).all({ ids: JSON.stringify(manifest.sessions) });
  manifest.archived = Object.fromEntries(archived.map((r) => [r.id, r.archived_at]));
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  const done: string[] = [];
  const undoMoves = () => { for (const rel of done.reverse()) move(join(dir, "files", rel), join(projectsDir(), rel)); };
  try {
    const files = manifest.moved.flatMap((rel) => jsonlUnder(join(projectsDir(), rel)));
    for (const rel of manifest.moved) { move(join(projectsDir(), rel), join(dir, "files", rel)); done.push(rel); }
    const sessions = manifest.sessions;
    trashAttachments(sessions, batch); // the chats' images go with them (attachments.db; undone below if the database step fails)
    db.transaction(() => {
      // A chat whose transcript sync has not read yet has no sessions row: nothing to archive or forget, only the tombstone so a late sync skips it.
      const known = new Set(db.query<{ id: string }, [string]>("SELECT id FROM sessions WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(sessions)).map((r) => r.id));
      archiveSessions(db, sessions, now);
      forgetSessions(db, sessions.filter((id) => known.has(id)), archiveEmpty, now);
      db.query("INSERT OR IGNORE INTO forgotten_sessions (id, forgotten_at) SELECT value, ? FROM json_each(?)").run(now.toISOString(), JSON.stringify(sessions.filter((id) => !known.has(id))));
      forgetFileRows(db, files);
    })();
  } catch (err) {
    try { undoMoves(); restoreAttachments(batch); rmSync(dir, { recursive: true, force: true }); } catch (back) {
      throw new Error(`delete of ${plan.length} chat(s) failed (${(err as Error).message}) and moving their files back failed too (${(back as Error).message}); they are in ${dir}`, { cause: err });
    }
    if (err instanceof CliError) throw err;
    throw new Error(`delete of ${plan.length} chat(s) failed, nothing was removed: ${(err as Error).message}`, { cause: err });
  }
  return { batch, trashed: manifest.sessions, skipped };
}

/** Brings a trashed batch back: files to their old places (beside a live file of the same name, never over it), database tombstones cleared; the next sync re-reads them. */
export function restoreTrash(db: Database, batch: string): { sessions: string[] } {
  if (!BATCH_ID.test(batch)) throw new CliError("batch: not a trash batch id");
  const dir = join(trashRoot(), batch);
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CliError(`restore ${batch}: that batch is gone (already restored?)`, 1, "not_found");
    throw new Error(`restore ${batch}: its manifest is unreadable: ${(err as Error).message}`, { cause: err });
  }
  // A retry after a failed restore: a file already in place whose trash copy is gone was moved by the earlier try (done).
  // A live file Claude Code recreated is never overwritten: the trashed one is restored beside it under another name.
  const inTrash = (rel: string) => existsSync(join(dir, "files", rel));
  const placed = manifest.moved.filter(inTrash).map((rel) => (existsSync(join(projectsDir(), rel)) ? besideName(rel, batch) : rel));
  for (const [i, rel] of manifest.moved.filter(inTrash).entries()) {
    if (existsSync(join(projectsDir(), placed[i]!))) throw new CliError(`restore ${batch}: ${placed[i]} is taken too; nothing more was moved`, 1, "conflict");
    move(join(dir, "files", rel), join(projectsDir(), placed[i]!));
  }
  const paths = [...manifest.moved, ...placed].flatMap((rel) => (existsSync(join(projectsDir(), rel)) ? jsonlUnder(join(projectsDir(), rel)) : []));
  db.transaction(() => {
    db.query("DELETE FROM forgotten_sessions WHERE id IN (SELECT value FROM json_each($ids))").run({ ids: JSON.stringify(manifest.sessions) });
    // The forget dropped the row with its archive mark; seed it so the chat comes back archived (sync keeps archived_at on upsert).
    for (const [id, at] of Object.entries(manifest.archived ?? {})) db.query("INSERT OR IGNORE INTO sessions (id, archived_at) VALUES (?, ?)").run(id, at);
    forgetFileRows(db, paths);
  })();
  restoreAttachments(batch);
  rmSync(dir, { recursive: true, force: true });
  return { sessions: manifest.sessions };
}
