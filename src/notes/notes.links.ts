import type { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { addNote } from "../brain/brain.memory.ts";
import { projectRootOf } from "../host/pins.ts";
import { sameFolder } from "../storage/path.same.ts";
import { guardDocPath, forgetDoc, indexDocs, writeIfUnchanged } from "../tasks/tasks.docs.ts";
import { parseChecklist, patchChecklist, setHeaderKey, type LinePatch } from "../tasks/tasks.docs.parse.ts";
import { docNew } from "../tasks/tasks.docs.write.ts";
import { canonKey } from "../tasks/tasks.samefolder.ts";
import { applyStep, getTask, updateFields, upsertTask } from "../tasks/tasks.store.ts";
import { TASK_TITLE_MAX, type Task, type TaskStatus } from "../tasks/tasks.types.ts";
import { decisionsOf } from "./notes.parse.ts";
import { saveNote, type Loc } from "./notes.store.ts";
import { GLOBAL_PROJECT, NOTE_SUMMARY_MAX, type Note } from "./notes.types.ts";

// What a note does for the rest of the app: a checklist line becomes a task (status kept in step both ways), a decision goes to the
// project brain, the text goes to a manager for a summary, and a note becomes a research or plan file.

/** The actor written to the history of a task the notes move. */
export const NOTES_BY = "notes";
const notFound = (what: string) => new CliError(`no ${what}`, 1, "not_found");
/** Task `doc` of a checklist line: `note:<id>#<key>`. */
export const itemDoc = (id: string, key: string): string => `note:${id}#${key}`;

/** True when the latest move of task `id` to done was made by the notes (the box), not the board or a manager. */
function doneByNotes(db: Database, id: number): boolean {
  return db.query<{ by: string }, [number]>("SELECT by FROM task_history WHERE task_id = ? AND new = 'done' AND kind IN ('created','status') ORDER BY id DESC LIMIT 1").get(id)?.by === NOTES_BY;
}

function moveTo(db: Database, t: Task, to: TaskStatus, now: number): void {
  if (t.status !== to) applyStep(db, t, { status: to, why: null, history: [{ kind: "status", field: "status", old: t.status, new: to }] }, NOTES_BY, now);
}

export interface LinkDeps { db: Database; now: () => number }

/** `notes.item.task`: the checklist line `key` becomes a task (once) and its `(T-n)` is written into the note. */
export function itemToTask(d: LinkDeps, loc: Loc, note: Note, key: string, cwd: string, by: string): Task {
  const item = parseChecklist(note.body.split("\n")).find((i) => i.key === key);
  if (!item) throw notFound(`checklist line ${key.slice(0, 40)} in this note`);
  const known = item.taskNo === null ? null : getTask(d.db, item.taskNo);
  if (known) return known;
  const doc = itemDoc(note.id, key);
  const project = canonKey(d.db, note.project, cwd);
  const task = upsertTask(d.db, { project, cwd, scope: `note:${project}`, source: "owner", title: item.text.slice(0, TASK_TITLE_MAX), extId: doc, kind: "item", doc, status: item.checked ? "done" : "todo" }, by, d.now()).task;
  saveNote(loc, { body: patchChecklist(note.body, [{ line: item.line, taskNo: task.id }]) }, { etag: note.etag, now: d.now() });
  return task;
}

/**
 * Brings the item tasks of `note` and its boxes in line: a ticked box completes the task; a cleared box on a task the note itself
 * completed reopens it; a task finished elsewhere gets its box ticked. The file is rewritten only if it is still what was read.
 * Returns how many tasks moved or lines were written.
 */
export function syncNote(d: LinkDeps, loc: Loc, note: Note, log: (l: string) => void = () => undefined): number {
  const now = d.now();
  const patches: LinePatch[] = [];
  let n = 0;
  for (const s of parseChecklist(note.body.split("\n"))) {
    const row = s.taskNo === null ? null : getTask(d.db, s.taskNo);
    if (!row || row.kind !== "item" || !row.doc?.startsWith(`note:${note.id}#`)) continue;
    if (row.title !== s.text.slice(0, TASK_TITLE_MAX)) updateFields(d.db, row.id, { title: s.text.slice(0, TASK_TITLE_MAX) }, NOTES_BY, now);
    if (row.status === "cancelled") continue;
    const done = row.status === "done";
    if (s.checked && !done) { moveTo(d.db, row, "done", now); n++; }
    else if (!s.checked && done && Date.parse(note.updated) > (row.doneAt ?? 0) && doneByNotes(d.db, row.id)) { moveTo(d.db, row, "todo", now); n++; }
    else if (!s.checked && done) patches.push({ line: s.line, checked: true });
  }
  if (patches.length) {
    try {
      saveNote(loc, { body: patchChecklist(note.body, patches) }, { etag: note.etag, now });
      n += patches.length;
    } catch (err) {
      if (!(err instanceof CliError && err.reason === "conflict")) throw err;
      log(`notes: ${note.path} changed while its boxes were being ticked; the next pass retries`);
    }
  }
  return n;
}

/** Note ids that have item tasks. */
export const notesWithItems = (db: Database): string[] =>
  db.query<{ id: string }, []>("SELECT DISTINCT substr(doc, 6, instr(doc, '#') - 6) AS id FROM tasks WHERE kind = 'item' AND doc LIKE 'note:%#%'").all().map((r) => r.id);

/** `notes.decision.brain`: a bullet under `## Decisions` is added to the project brain's decisions (the owner's write path of `brain add`). */
export async function decisionToBrain(note: Note, key: string): Promise<{ added: boolean; text: string }> {
  if (note.project === GLOBAL_PROJECT) throw new CliError("a decision goes to a project brain; move this note into a project first");
  const d = decisionsOf(note.body).find((x) => x.key === key);
  if (!d) throw notFound(`decision ${key.slice(0, 40)} in this note`);
  const r = await addNote({ scope: "project", text: d.text, actor: "owner", key: note.project, section: "decisions" });
  return { added: !r.merged, text: d.text };
}

/** `notes.summarise`: the note's text for the owner's message to the manager, cut at NOTE_SUMMARY_MAX characters. */
export function summaryOf(note: Note): { title: string; text: string; truncated: boolean } {
  const full = `# ${note.title}\n\n${note.body.trim()}`;
  const truncated = full.length > NOTE_SUMMARY_MAX;
  return { title: note.title, text: truncated ? full.slice(0, NOTE_SUMMARY_MAX) : full, truncated };
}

/** `notes.promote`: `tasks.doc.new` makes the research or plan file and card; the note's text is added under `## From note` with a `from_note:` line. */
export function promoteNote(d: LinkDeps, note: Note, a: { kind: "research" | "plan"; cwd: string }, log: (l: string) => void): { path: string; task: Task } {
  const made = docNew(d.db, { cwd: a.cwd, kind: a.kind, title: note.title }, d.now(), log, sameFolder);
  const root = projectRootOf(a.cwd);
  const abs = guardDocPath(root, made.path);
  if (!abs) throw new CliError(`${made.path} was created but cannot be read back`, 1, "server");
  const text = readFileSync(abs, "utf8");
  const next = `${setHeaderKey(text, "from_note", note.id)}\n## From note\n\n${note.body.trim()}\n`;
  if (!writeIfUnchanged(abs, next, Math.floor(statSync(abs).mtimeMs))) throw new CliError(`${made.path} changed meanwhile; try again`, 1, "conflict");
  const { project } = made.task; // the key the folder has already, which may be another spelling than `a.cwd`
  forgetDoc(d.db, project, made.path);
  indexDocs(d.db, project, a.cwd, d.now(), log);
  return { path: made.path, task: getTask(d.db, made.task.id) ?? made.task };
}
