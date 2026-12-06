import type { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, claudeDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { archiveSessions, forgetSessions } from "../db/sessions.archive.repository.ts";

// Delete of a Workspace chat. A chat is a row of claude-manager's database (`sessions`, ingested from Claude Code's transcript
// `~/.claude/projects/<project>/<id>.jsonl` plus the `<id>/` folder of its subagents), and, while open, a host manager. The
// transcript is never removed: it moves to `<app dir>/trash/chats/<batch>/` with a manifest, the database rows are forgotten
// (so sync does not read them back), and `restoreTrash` reverses both. Nothing here purges the trash.

const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const BATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MANIFEST = "manifest.json";
const EXDEV = "EXDEV";

export const trashRoot = (): string => join(appDir(), "trash", "chats");
const projectsDir = (): string => join(claudeDir(), "projects");

/** What a batch remembers: the sessions and, per moved entry, its path under the Claude projects dir. */
interface Manifest { v: 1; at: string; sessions: string[]; moved: string[] }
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

/**
 * Moves the sessions' transcripts to the trash and forgets them in the database, as one batch (one Undo). A session with no
 * transcript on disk is skipped, since forgetting it would lose its usage history for good. Throws (after moving the files
 * back) when the database step fails. Call it under withWriteLock; archive-then-forget is what `sessions forget` already requires.
 */
export function trashSessions(db: Database, ids: readonly string[], archiveEmpty: boolean, now = new Date()): TrashResult {
  const skipped: TrashResult["skipped"] = [];
  const plan: { id: string; rels: string[] }[] = [];
  for (const id of ids) {
    if (!SESSION_ID.test(id)) { skipped.push({ id, reason: "not a session id" }); continue; }
    const rels = transcriptEntries(id);
    if (rels.length) plan.push({ id, rels }); else skipped.push({ id, reason: "no transcript on this computer to keep" });
  }
  const batch = `${now.toISOString().replace(/[-:.]/g, "")}-${crypto.randomUUID().slice(0, 8)}`;
  if (!plan.length) return { batch, trashed: [], skipped };
  const dir = join(trashRoot(), batch);
  const manifest: Manifest = { v: 1, at: now.toISOString(), sessions: plan.map((p) => p.id), moved: plan.flatMap((p) => p.rels) };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 }); // first: a crash mid-move still says what went where
  const done: string[] = [];
  const undoMoves = () => { for (const rel of done.reverse()) move(join(dir, "files", rel), join(projectsDir(), rel)); };
  try {
    const files = manifest.moved.flatMap((rel) => jsonlUnder(join(projectsDir(), rel)));
    for (const rel of manifest.moved) { move(join(projectsDir(), rel), join(dir, "files", rel)); done.push(rel); }
    const sessions = manifest.sessions;
    db.transaction(() => { archiveSessions(db, sessions, now); forgetSessions(db, sessions, archiveEmpty, now); forgetFileRows(db, files); })();
  } catch (err) {
    try { undoMoves(); rmSync(dir, { recursive: true, force: true }); } catch (back) {
      throw new Error(`delete of ${plan.length} chat(s) failed (${(err as Error).message}) and moving their files back failed too (${(back as Error).message}); they are in ${dir}`, { cause: err });
    }
    if (err instanceof CliError) throw err;
    throw new Error(`delete of ${plan.length} chat(s) failed, nothing was removed: ${(err as Error).message}`, { cause: err });
  }
  return { batch, trashed: manifest.sessions, skipped };
}

/** Brings a trashed batch back: files to their old places (refused if any is taken), database tombstones cleared; the next sync re-reads them. */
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
  const inTrash = (rel: string) => existsSync(join(dir, "files", rel));
  const taken = manifest.moved.filter((rel) => existsSync(join(projectsDir(), rel)) && inTrash(rel));
  if (taken.length) throw new CliError(`restore ${batch}: ${taken.length} file(s) are back in place already (${taken[0]}…); nothing was changed`, 1, "conflict");
  for (const rel of manifest.moved.filter(inTrash)) move(join(dir, "files", rel), join(projectsDir(), rel));
  const paths = manifest.moved.flatMap((rel) => jsonlUnder(join(projectsDir(), rel)));
  db.transaction(() => {
    db.query("DELETE FROM forgotten_sessions WHERE id IN (SELECT value FROM json_each($ids))").run({ ids: JSON.stringify(manifest.sessions) });
    forgetFileRows(db, paths);
  })();
  rmSync(dir, { recursive: true, force: true });
  return { sessions: manifest.sessions };
}
