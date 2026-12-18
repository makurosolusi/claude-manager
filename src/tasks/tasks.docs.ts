import type { Database } from "bun:sqlite";
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { projectRootOf } from "../host/pins.ts";
import { docStatus, parseDoc, patchChecklist, type DocKind, type LinePatch } from "./tasks.docs.parse.ts";
import { applyStep, findByExt, getTask, updateFields, upsertTask } from "./tasks.store.ts";
import { DOC_BYTES_MAX, DOC_FILES_MAX, TASK_TITLE_MAX, type Task, type TaskStatus } from "./tasks.types.ts";

// The docs index: docs/plans/*.md and docs/research/*.md become cards (a plan's steps become child tasks). The host writes `(T-n)`
// and `[x]` back into a plan file only when its mtime is still what the index read.

const DOC_DIRS: readonly DocKind[] = ["research", "plan"];
/** Folder of each kind; a plan's steps are the "step" kind. */
export const docDirOf = (kind: DocKind) => (kind === "plan" ? "docs/plans" : "docs/research");
const PATH_RE = /^docs\/(plans|research)\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const BY = "docs";

/**
 * The absolute path of doc `rel` under `root`, or null. Only `docs/plans/*.md` and `docs/research/*.md` pass; the file and its
 * folders must not be symlinks, and the real path must stay inside the real root.
 */
export function guardDocPath(root: string, rel: string): string | null {
  if (!PATH_RE.test(rel) || rel.includes("..")) return null;
  try {
    const realRoot = realpathSync(root);
    const parts = rel.split("/");
    let cur = realRoot;
    for (const p of parts) {
      cur = join(cur, p);
      if (lstatSync(cur).isSymbolicLink()) return null;
    }
    const real = realpathSync(cur);
    return real.startsWith(realRoot + sep) && lstatSync(real).isFile() ? real : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw new Error(`check doc path ${rel}: ${(err as Error).message}`, { cause: err });
  }
}

/** Moves `t` to `to` (the file is the truth for a document's status); history by "docs". */
function moveTo(db: Database, t: Task, to: TaskStatus, now: number): void {
  if (t.status === to) return;
  applyStep(db, t, { status: to, why: null, history: [{ kind: "status", field: "status", old: t.status, new: to }] }, BY, now);
}

/** The doc files of a project, repo-relative, at most DOC_FILES_MAX. */
function docFiles(root: string): string[] {
  const out: string[] = [];
  for (const kind of DOC_DIRS) {
    const dir = docDirOf(kind);
    let names: string[];
    try {
      names = readdirSync(join(root, dir)).filter((n) => n.endsWith(".md")).sort();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") continue;
      throw new Error(`list ${dir}: ${(err as Error).message}`, { cause: err });
    }
    out.push(...names.map((n) => `${dir}/${n}`));
  }
  return out.slice(0, DOC_FILES_MAX);
}

/** Writes `text` over `abs` only when its mtime is still `mtimeMs`; false (nothing written) when it changed meanwhile. */
export function writeIfUnchanged(abs: string, text: string, mtimeMs: number): boolean {
  if (Math.floor(statSync(abs).mtimeMs) !== mtimeMs) return false;
  const tmp = `${abs}.cm-${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: statSync(abs).mode & 0o777 });
  if (Math.floor(statSync(abs).mtimeMs) !== mtimeMs) { // a second look just before the swap
    unlinkSync(tmp);
    return false;
  }
  renameSync(tmp, abs);
  return true;
}

/** Makes the next index pass treat the file as edited, whatever its mtime says (a rewrite within the same millisecond keeps it). */
export const forgetDoc = (db: Database, project: string, rel: string): void => void db.run("DELETE FROM task_docs WHERE project = ? AND path = ?", [project, rel]);

interface Ctx { db: Database; project: string; cwd: string; scope: string; now: number; by: string }

/** Indexes one document: its card, its parent link and its steps; returns the writes to make back into the file. */
function indexOne(c: Ctx, rel: string, text: string, changed: boolean): LinePatch[] {
  const d = parseDoc(text);
  const kind: DocKind = rel.startsWith("docs/plans/") ? "plan" : "research";
  const title = (d.title || rel).slice(0, TASK_TITLE_MAX);
  const want = docStatus(kind, d.header.status);
  const base = { project: c.project, cwd: c.cwd, scope: c.scope, source: "auto" as const };
  const card = upsertTask(c.db, { ...base, title, extId: rel, kind, doc: rel, status: want ?? "backlog" }, c.by, c.now).task;
  const research = kind === "plan" && d.header.research ? findByExt(c.db, "auto", c.scope, d.header.research) : null;
  updateFields(c.db, card.id, { title, ...(research ? { parentId: research.id } : {}) }, c.by, c.now);
  if (changed && want) moveTo(c.db, getTask(c.db, card.id)!, want, c.now);
  const patches: LinePatch[] = [];
  if (kind !== "plan") return patches;
  for (const s of d.steps) {
    const known = s.taskNo === null ? null : getTask(c.db, s.taskNo);
    const doc = `${rel}#${s.key}`;
    const row = known && known.doc?.startsWith(`${rel}#`) ? known
      : upsertTask(c.db, { ...base, title: s.text.slice(0, TASK_TITLE_MAX), extId: doc, kind: "step", doc, parentId: card.id, status: s.checked ? "done" : "todo" }, c.by, c.now).task;
    if (row.id !== s.taskNo) patches.push({ line: s.line, taskNo: row.id });
    if (row.title !== s.text) updateFields(c.db, row.id, { title: s.text.slice(0, TASK_TITLE_MAX), parentId: card.id }, c.by, c.now);
    const done = row.status === "done";
    if (changed && s.checked !== done && row.status !== "cancelled") moveTo(c.db, row, s.checked ? "done" : "todo", c.now);
    else if (!changed && done && !s.checked) patches.push({ line: s.line, checked: true });
  }
  return patches;
}

/**
 * Indexes the docs of the project rooted at `cwd`; returns how many files were (re)processed. A file whose mtime is unchanged since
 * the last pass is only read again to write back a step that finished on the board.
 */
export function indexDocs(db: Database, project: string, cwd: string, now: number, log: (line: string) => void = () => undefined): number {
  const root = projectRootOf(cwd);
  const c: Ctx = { db, project, cwd, scope: `doc:${project}`, now, by: BY };
  let n = 0;
  for (const rel of docFiles(root)) {
    try {
      const abs = guardDocPath(root, rel);
      if (!abs) continue;
      const mtime = Math.floor(statSync(abs).mtimeMs);
      if (statSync(abs).size > DOC_BYTES_MAX) continue;
      const prev = db.query<{ mtime: number }, [string, string]>("SELECT mtime_ms AS mtime FROM task_docs WHERE project = ? AND path = ?").get(project, rel)?.mtime;
      const text = readFileSync(abs, "utf8");
      const patches = indexOne(c, rel, text, prev !== mtime);
      let seen = mtime;
      if (patches.length) {
        const next = patchChecklist(text, patches);
        if (next !== text && writeIfUnchanged(abs, next, mtime)) seen = Math.floor(statSync(abs).mtimeMs);
        else if (next !== text) seen = -1; // the file moved under us: forget this pass, the next one retries
      }
      const id = findByExt(db, "auto", c.scope, rel)?.id ?? null;
      db.run("INSERT INTO task_docs (project, path, mtime_ms, task_id) VALUES (?,?,?,?) ON CONFLICT(project, path) DO UPDATE SET mtime_ms = excluded.mtime_ms, task_id = excluded.task_id", [project, rel, seen, id]);
      n++;
    } catch (err) {
      log(`tasks: doc ${rel} of ${project} not indexed: ${(err as Error).message}`);
    }
  }
  return n;
}
