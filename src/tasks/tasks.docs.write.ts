import type { Database } from "bun:sqlite";
import { lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { CliError } from "../cli.error.ts";
import { projectRootOf } from "../host/pins.ts";
import { realPath } from "../storage/path.real.ts";
import { docDirOf, forgetDoc, guardDocPath, indexDocs, writeIfUnchanged } from "./tasks.docs.ts";
import { docTemplate, setHeaderKey, slugOf, type DocKind } from "./tasks.docs.parse.ts";
import { projectKeyIn, type SameFolder } from "./tasks.samefolder.ts";
import { findByExt, getTask } from "./tasks.store.ts";
import { TASK_TITLE_MAX, taskRef, type Task } from "./tasks.types.ts";

// The verbs that create or change a document file: new research/plan, promote a research to a plan, close a research.

const conflict = (msg: string) => new CliError(msg, 1, "conflict");

/** Makes `docs/<plans|research>` under `root` (no symlink on the way) and returns its absolute path. */
function ensureDocDir(root: string, kind: DocKind): string {
  const realRoot = realPath(root);
  let cur = realRoot;
  for (const p of docDirOf(kind).split("/")) {
    cur = join(cur, p);
    try {
      mkdirSync(cur, { mode: 0o755 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new CliError(`cannot create ${p} in the project: ${(err as Error).message}`);
    }
    if (lstatSync(cur).isSymbolicLink() || !realPath(cur).startsWith(realRoot + sep)) throw new CliError(`${docDirOf(kind)} is a symlink or leaves the project`);
  }
  return cur;
}

/** Creates `rel` from `content`; 409 when it exists. */
function createFile(root: string, kind: DocKind, name: string, content: string): string {
  const dir = ensureDocDir(root, kind);
  try {
    writeFileSync(join(dir, name), content, { flag: "wx", mode: 0o644 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw conflict(`${docDirOf(kind)}/${name} exists already`);
    throw new CliError(`cannot write ${docDirOf(kind)}/${name}: ${(err as Error).message}`);
  }
  return `${docDirOf(kind)}/${name}`;
}

/** `tasks.doc.new`: creates the file from its template and indexes it; returns the path and the new card. `same` finds the project of a folder spelled another way. */
export function docNew(db: Database, a: { cwd: string; kind: DocKind; title: string }, now: number, log: (l: string) => void, same: SameFolder = () => false): { path: string; task: Task } {
  if (a.kind !== "research" && a.kind !== "plan") throw new CliError('kind must be "research" or "plan"');
  if (typeof a.cwd !== "string" || !a.cwd.startsWith("/")) throw new CliError("cwd must be an absolute path");
  const title = typeof a.title === "string" ? a.title.replace(/\s+/g, " ").trim() : "";
  const slug = slugOf(title);
  if (!slug || title.length > TASK_TITLE_MAX) throw new CliError(`title must have letters or digits and be at most ${TASK_TITLE_MAX} characters`);
  const root = projectRootOf(a.cwd);
  const path = createFile(root, a.kind, `${slug}.md`, docTemplate(a.kind, title));
  const project = projectKeyIn(db, a.cwd, same);
  indexDocs(db, project, a.cwd, now, log);
  const task = findByExt(db, "auto", `doc:${project}`, path);
  if (!task) throw new CliError(`${path} was created but not indexed; see the host log`, 1, "server");
  return { path, task };
}

/** The research card `id` with its guarded file, text and mtime; 404/400 when it is not an indexed research document. */
function researchOf(db: Database, id: unknown): { task: Task; root: string; abs: string; text: string; mtime: number } {
  const task = typeof id === "number" ? getTask(db, id) : null;
  if (!task) throw new CliError(`no task ${typeof id === "number" ? taskRef(id) : "?"}`, 1, "not_found");
  if (task.kind !== "research" || !task.doc) throw new CliError(`${taskRef(task.id)} is not a research document`);
  const root = projectRootOf(task.cwd);
  const abs = guardDocPath(root, task.doc);
  if (!abs) throw new CliError(`${task.doc} is not readable as a document`, 1, "not_found");
  return { task, root, abs, text: readFileSync(abs, "utf8"), mtime: Math.floor(statSync(abs).mtimeMs) };
}

function rewrite(db: Database, r: ReturnType<typeof researchOf>, edit: (t: string) => string): void {
  if (!writeIfUnchanged(r.abs, edit(r.text), r.mtime)) throw conflict(`${r.task.doc} changed meanwhile; try again`);
  forgetDoc(db, r.task.project, r.task.doc!);
}

/** `tasks.doc.promote`: a plan file (same name) is created from the research, which becomes `promoted` and points at it. */
export function docPromote(db: Database, a: { id: number }, now: number, log: (l: string) => void): { task: Task } {
  const r = researchOf(db, a.id);
  const title = r.task.title;
  const plan = createFile(r.root, "plan", basename(r.task.doc!), docTemplate("plan", title, r.task.doc!));
  rewrite(db, r, (t) => setHeaderKey(setHeaderKey(t, "status", "promoted"), "plan", plan));
  indexDocs(db, r.task.project, r.task.cwd, now, log);
  const task = findByExt(db, "auto", r.task.scope, plan);
  if (!task) throw new CliError(`${plan} was created but not indexed; see the host log`, 1, "server");
  return { task };
}

/** `tasks.doc.close`: the research is marked `closed` with the reason written into its header. */
export function docClose(db: Database, a: { id: number; reason: string }, now: number, log: (l: string) => void): { task: Task } {
  const reason = typeof a.reason === "string" ? a.reason.replace(/\s+/g, " ").trim() : "";
  if (!reason) throw new CliError("reason must not be empty");
  const r = researchOf(db, a.id);
  rewrite(db, r, (t) => setHeaderKey(setHeaderKey(t, "status", "closed"), "reason", reason));
  indexDocs(db, r.task.project, r.task.cwd, now, log);
  return { task: getTask(db, r.task.id)! };
}
