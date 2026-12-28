import type { Database } from "bun:sqlite";
import { lstatSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { projectRootOf } from "../host/pins.ts";
import { realPath } from "../storage/path.real.ts";
import { docStatus, parseDoc, patchChecklist, taskNoOfHeader, taskNosInName, taskNosInTitle, type DocKind, type LinePatch } from "./tasks.docs.parse.ts";
import { applyStep, closesWith, closeWith, findByExt, getTask, lastMove, stepsOf, updateFields, upsertTask, WITH } from "./tasks.store.ts";
import { DOC_BYTES_MAX, DOC_FILES_MAX, isMaterial, isOpen, TASK_TITLE_MAX, type Task, type TaskStatus } from "./tasks.types.ts";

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
    const realRoot = realPath(root);
    const parts = rel.split("/");
    let cur = realRoot;
    for (const p of parts) {
      cur = join(cur, p);
      if (lstatSync(cur).isSymbolicLink()) return null;
    }
    const real = realPath(cur);
    return real.startsWith(realRoot + sep) && lstatSync(real).isFile() ? real : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw new Error(`check doc path ${rel}: ${(err as Error).message}`, { cause: err });
  }
}

/** True when the latest move of task `id` to done was made by this index (the file's [x]), not by the board, a manager or a merge. */
function doneByFile(db: Database, id: number): boolean {
  return db.query<{ by: string }, [number]>("SELECT by FROM task_history WHERE task_id = ? AND new = 'done' AND kind IN ('created','status') ORDER BY id DESC LIMIT 1").get(id)?.by === BY;
}

/** True when the file itself closed card `id`: not the board, a manager, or a close that came with another task's. */
function closedByFile(db: Database, id: number): boolean {
  const m = db.query<{ by: string; ref: string | null }, [number]>("SELECT by, ref FROM task_history WHERE task_id = ? AND kind IN ('created','status') ORDER BY id DESC LIMIT 1").get(id);
  return m?.by === BY && !m.ref?.startsWith(WITH);
}

const parentOf = (db: Database, t: Task): Task | null => (t.parentId === null ? null : getTask(db, t.parentId));

/** The card has no task yet: nothing above it, or only a document. */
function isLoose(db: Database, card: Task): boolean {
  const above = parentOf(db, card);
  return !above || isMaterial(above);
}

/** The first of `numbers` that `card` can go under: it exists, is of this project, is work, and is not below the card. */
function usableTask(c: Ctx, card: Task, numbers: number[]): Task | null {
  for (const n of numbers) {
    const t = getTask(c.db, n);
    if (t && t.project === c.project && !isMaterial(t) && !stepsOf(c.db, card.id).some((s) => s.id === n)) return t;
  }
  return null;
}

/** An open card under a task that is closed closes with it, so the Undo of that close opens it again. */
function closeWithItsTask(c: Ctx, card: Task): void {
  if (!isOpen(card.status)) return;
  let task = parentOf(c.db, card);
  while (task && isMaterial(task)) task = parentOf(c.db, task);
  if (!task || isOpen(task.status) || task.result === "merged") return;
  const move = lastMove(c.db, task.id);
  if (!move) return;
  const own = lastMove(c.db, card.id);
  if (own && own.id > move.id && /^(owner|telegram):/.test(own.by)) return; // he opened it after the task closed
  const to = closesWith(c.db, card, task.status, c.by);
  if (to) closeWith(c.db, card, task.id, to, c.by, c.now);
}

/** The document's own title as its card holds it: "" when the card only has the path, and without a last word the cut may have split. */
function ownTitle(card: Task, path: string | null): string {
  if (path && path.startsWith(card.title)) return "";
  return card.title.length < TASK_TITLE_MAX ? card.title : card.title.replace(/\S+$/, "");
}

/** Every pass, without reading a file: a card with no task takes the one its file name or title names, and closes with a closed one. */
function settleCards(c: Ctx, log: (line: string) => void): void {
  const ids = c.db.query<{ id: number }, [string]>("SELECT id FROM tasks WHERE source = 'auto' AND scope = ? AND kind IN ('research','plan') ORDER BY id").all(c.scope).map((r) => r.id);
  const each = (what: string, run: (card: Task) => void): void => {
    for (const id of ids) {
      try {
        run(getTask(c.db, id)!);
      } catch (err) {
        log(`tasks: ${what} document T-${id} of ${c.project}: ${(err as Error).message}`);
      }
    }
  };
  each("link", (card) => {
    const { path } = c.db.query<{ path: string | null }, [number]>("SELECT ext_id AS path FROM tasks WHERE id = ?").get(card.id)!;
    const numbers = [...taskNosInName(path ?? ""), ...taskNosInTitle(ownTitle(card, path))];
    const task = numbers.length && isLoose(c.db, card) ? usableTask(c, card, numbers) : null;
    if (task) updateFields(c.db, card.id, { parentId: task.id }, c.by, c.now);
  });
  // After every link is made: a card may stand under another document that only now has its task.
  each("close", (card) => closeWithItsTask(c, card));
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
  // "wx": a path someone planted (a symlink, say) is never written through; the name is random so it cannot be guessed ahead.
  const tmp = `${abs}.cm-${process.pid}-${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: statSync(abs).mode & 0o777, flag: "wx" });
    if (Math.floor(statSync(abs).mtimeMs) === mtimeMs) { // a second look just before the swap
      renameSync(tmp, abs);
      return true;
    }
  } catch (err) {
    dropTemp(tmp);
    throw new Error(`write ${abs}: ${(err as Error).message}`, { cause: err });
  }
  dropTemp(tmp);
  return false;
}

/** Removes a temp file; one that is already gone is fine. */
function dropTemp(tmp: string): void {
  try {
    unlinkSync(tmp);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`remove ${tmp}: ${(err as Error).message}`, { cause: err });
  }
}

/** Makes the next index pass treat the file as edited, whatever its mtime says (a rewrite within the same millisecond keeps it). */
export const forgetDoc = (db: Database, project: string, rel: string): void => void db.run("DELETE FROM task_docs WHERE project = ? AND path = ?", [project, rel]);

/** How long after its mtime a file may still be rewritten in the same mtime tick (coarse filesystem clocks). */
const RACY_WINDOW_MS = 2000;
const isRacy = (mtimeMs: number): boolean => Date.now() - mtimeMs < RACY_WINDOW_MS;
const hashOf = (text: string): string => new Bun.CryptoHasher("sha256").update(text).digest("hex");

interface Ctx { db: Database; project: string; cwd: string; scope: string; now: number; by: string }

/** Indexes one document: its card, its parent link and its steps; returns the writes to make back into the file. */
function indexOne(c: Ctx, rel: string, text: string, changed: boolean, mtime: number): LinePatch[] {
  const d = parseDoc(text);
  const kind: DocKind = rel.startsWith("docs/plans/") ? "plan" : "research";
  const title = (d.title || rel).slice(0, TASK_TITLE_MAX);
  const want = docStatus(kind, d.header.status);
  const base = { project: c.project, cwd: c.cwd, scope: c.scope, source: "auto" as const };
  const card = upsertTask(c.db, { ...base, title, extId: rel, kind, doc: rel, status: want ?? "backlog" }, c.by, c.now).task;
  // A task named in the header beats the file name, that beats the title, and all beat `research:`; a link to a task is never cut.
  const loose = isLoose(c.db, card);
  const task = usableTask(c, card, taskNoOfHeader(d.header.task)) ?? (loose ? usableTask(c, card, [...taskNosInName(rel), ...taskNosInTitle(d.title)]) : null);
  const research = !task && loose && kind === "plan" && d.header.research ? findByExt(c.db, "auto", c.scope, d.header.research) : null;
  const parent = task ?? research;
  updateFields(c.db, card.id, { title, ...(parent ? { parentId: parent.id } : {}) }, c.by, c.now);
  const cur = getTask(c.db, card.id)!;
  // An edit does not open closed work, unless the file itself had closed it.
  if (changed && want && (!isOpen(want) || isOpen(cur.status) || closedByFile(c.db, cur.id))) moveTo(c.db, cur, want, c.now);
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
    if (row.status === "cancelled") continue;
    if (s.checked && !done) moveTo(c.db, row, "done", c.now);
    // A clear box on a done task reopens it only when the file itself had made it done (the [x] was removed) and was saved after
    // that; a task the board finished while the file is merely behind gets its [x] written back instead.
    else if (!s.checked && done && changed && mtime > (row.doneAt ?? 0) && doneByFile(c.db, row.id)) moveTo(c.db, row, "todo", c.now);
    else if (!s.checked && done) patches.push({ line: s.line, checked: true });
  }
  return patches;
}

/**
 * Indexes the docs of the project rooted at `cwd`; returns how many files were (re)processed. A file whose mtime and size are
 * unchanged since the last pass, and none of whose steps changed on the board since, is neither read nor written.
 */
export function indexDocs(db: Database, project: string, cwd: string, now: number, log: (line: string) => void = () => undefined): number {
  const root = projectRootOf(cwd);
  const c: Ctx = { db, project, cwd, scope: `doc:${project}`, now, by: BY };
  let n = 0;
  for (const rel of docFiles(root)) {
    try {
      const abs = guardDocPath(root, rel);
      if (!abs) continue;
      const st = statSync(abs);
      const mtime = Math.floor(st.mtimeMs);
      if (st.size > DOC_BYTES_MAX) continue;
      const prev = db.query<{ mtime: number; size: number; at: number; hash: string | null }, [string, string]>("SELECT mtime_ms AS mtime, size_bytes AS size, indexed_at AS at, hash FROM task_docs WHERE project = ? AND path = ?").get(project, rel);
      const stepMoved = prev && db.query("SELECT 1 FROM tasks WHERE kind = 'step' AND substr(doc, 1, ?) = ? AND updated_at > ? LIMIT 1").get(rel.length + 1, `${rel}#`, prev.at);
      const sameStat = !!prev && prev.mtime === mtime && prev.size === st.size;
      // A file indexed while its mtime was still recent may be edited again within the same mtime tick and size (a "[x]" to "[ ]"),
      // so its stat looks untouched; for such a file the stored content hash decides (like git's "racy" index entries).
      const text = sameStat && !stepMoved && prev.hash === null ? "" : readFileSync(abs, "utf8");
      const edited = !sameStat || (prev.hash !== null && prev.hash !== hashOf(text));
      if (sameStat && !stepMoved && !edited) {
        if (prev.hash !== null && !isRacy(mtime)) db.run("UPDATE task_docs SET hash = NULL WHERE project = ? AND path = ?", [project, rel]); // the window has passed
        continue;
      }
      const patches = indexOne(c, rel, text, !prev || edited, mtime);
      let [seen, size, final] = [mtime, st.size, text];
      if (patches.length) {
        const next = patchChecklist(text, patches);
        if (next !== text && writeIfUnchanged(abs, next, mtime)) [seen, size, final] = [Math.floor(statSync(abs).mtimeMs), statSync(abs).size, next];
        else if (next !== text) seen = -1; // the file moved under us: forget this pass, the next one retries
      }
      const id = findByExt(db, "auto", c.scope, rel)?.id ?? null;
      db.run(`INSERT INTO task_docs (project, path, mtime_ms, size_bytes, indexed_at, task_id, hash) VALUES (?,?,?,?,?,?,?) ON CONFLICT(project, path)
        DO UPDATE SET mtime_ms = excluded.mtime_ms, size_bytes = excluded.size_bytes, indexed_at = excluded.indexed_at, task_id = excluded.task_id, hash = excluded.hash`,
      [project, rel, seen, size, now, id, isRacy(seen) ? hashOf(final) : null]);
      n++;
    } catch (err) {
      log(`tasks: doc ${rel} of ${project} not indexed: ${(err as Error).message}`);
    }
  }
  settleCards(c, log);
  return n;
}
