import { Database } from "bun:sqlite";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { isPrivate } from "../projects/projects.private.ts";
import { tasksDir } from "../tasks/tasks.db.ts";
import { PROJECT_SPECIFIC } from "./brain.global.store.ts";
import { addNote } from "./brain.memory.ts";
import { BRAIN_FILE_MODE, brainRoot, ensureBrainRoot } from "./brain.paths.ts";
import { profileRefusal } from "./brain.profile.ts";
import { nearDuplicate } from "./brain.score.ts";

// Owner signal capture (T-510 task A): the owner's lasting preferences and corrections, taken from his own messages in the
// task inbox with no model call. A sentence with a lasting marker ("from now on", "jangan lagi") or a negation he repeats
// becomes a note: a general one a global candidate whose evidence is his verbatim sentence (so it activates as
// "owner-words"), a project-specific one a project note. Nothing new is injected: the notes compete in the existing budgets.
// Message texts are never logged; only refs ("inbox#30") and keys.

const OWNER_CHANNELS = ["web", "telegram"] as const;
export const LEARN_BY = "manager:learn" as const;
export const LEARN_SENTENCE_MIN = 12;
export const LEARN_SENTENCE_MAX = 200;
/** Captures per project per (UTC) day. */
export const LEARN_DAILY_CAP = 3;
export const LEARN_REPEAT_WINDOW_MS = 30 * 24 * 60 * 60_000;
const CAPTURED_MAX = 200;
const PENDING_MAX = 100;
/** Inbox rows read per run; the cursor picks up the rest next run. */
const ROWS_PER_RUN = 500;

const MARKER = /\b(?:selalu|setiap kali|mulai sekarang|lain kali|jangan pernah|jangan lagi|ingat|sudah (?:saya|aku) bilang|always|from now on|next time|never|remember|i told you)\b/i;
const NEGATION = /\b(?:no|not|never|don'?t|do not|jangan|tidak|bukan|gak|nggak|ga)\b/i;
const QUESTION = /\?\s*$|^(?:what|why|how|apa|apakah|kenapa|mengapa|bagaimana|gimana)\b/i;

export interface LearnCaptured { ref: string; key: string; scope: "global" | "project"; id: string; clause: string; at: string; repeats: number }
export interface LearnPending { clause: string; refs: string[]; firstAt: string }
export interface LearnState { v: 1; cursor: number; captured: LearnCaptured[]; pending: LearnPending[] }
export interface LearnResult { captured: number; errors: string[] }

interface Row { id: number; project: string; cwd: string; text: string; at: number }

export const learnFile = () => join(brainRoot(), "_learn.json");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const empty = (): LearnState => ({ v: 1, cursor: 0, captured: [], pending: [] });

export function readLearn(): LearnState {
  const path = learnFile();
  if (!existsSync(path)) return empty();
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as LearnState;
    return s?.v === 1 && Number.isInteger(s.cursor) ? { ...empty(), ...s } : empty();
  } catch (err) {
    throw new Error(`read ${path}: ${msg(err)}`, { cause: err });
  }
}

function writeLearn(s: LearnState): void {
  ensureBrainRoot();
  const path = learnFile();
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: BRAIN_FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${msg(err)}`, { cause: err });
  }
}

function newRows(cursor: number): Row[] {
  const path = join(tasksDir(), "tasks.db");
  if (!existsSync(path)) return [];
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    db.run("PRAGMA busy_timeout = 2000");
    return db.query<Row, (string | number)[]>(`SELECT id, project, cwd, text, at FROM task_inbox WHERE id > ? AND channel IN (${OWNER_CHANNELS.map(() => "?").join(",")}) ORDER BY id LIMIT ?`)
      .all(cursor, ...OWNER_CHANNELS, ROWS_PER_RUN);
  } catch (err) {
    throw new Error(`read the task inbox after #${cursor}: ${msg(err)}`, { cause: err });
  } finally {
    db?.close();
  }
}

/** The sentences of a message that may become a note: 12 to 200 chars, not a question, no secret or personal data. */
export function candidateSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim().replace(/\s+/g, " ")).filter((s) =>
    s.length >= LEARN_SENTENCE_MIN && s.length <= LEARN_SENTENCE_MAX && !QUESTION.test(s) && !maskText(s).masked && !profileRefusal(s));
}

/** Project-specific: names a path, file or call (PROJECT_SPECIFIC), or the project's folder name. */
const projectSpecific = (s: string, cwd: string): boolean => {
  const name = basename(cwd).toLowerCase();
  return PROJECT_SPECIFIC.test(s) || (name.length >= 3 && s.toLowerCase().includes(name));
};

const day = (iso: string) => iso.slice(0, 10);

/** Files one sentence as a note; returns the note id. */
async function fileNote(s: string, row: Row, now: Date): Promise<{ scope: "global" | "project"; id: string }> {
  if (projectSpecific(s, row.cwd)) {
    const text = `Owner said (${day(now.toISOString())}): "${s}"`;
    const r = await addNote({ scope: "project", key: row.project, cwd: row.cwd, section: NEGATION.test(s) ? "donts" : "conventions", text, actor: LEARN_BY, now });
    return { scope: "project", id: r.item.id };
  }
  const r = await addNote({ scope: "global", text: s, evidence: s, actor: LEARN_BY, now });
  return { scope: "global", id: r.item.id };
}

let running = false;

/**
 * Reads the owner's inbox messages after the cursor and captures lasting preferences and repeated corrections, at most
 * LEARN_DAILY_CAP per project per day; private projects are skipped. Runs once per row: the cursor always advances.
 */
export async function scanOwnerSignals(now = new Date()): Promise<LearnResult> {
  const out: LearnResult = { captured: 0, errors: [] };
  if (running) return out;
  running = true;
  try {
    const s = readLearn();
    const rows = newRows(s.cursor);
    if (!rows.length) return out;
    const at = now.toISOString();
    s.pending = s.pending.filter((p) => now.getTime() - Date.parse(p.firstAt) <= LEARN_REPEAT_WINDOW_MS);
    const privacy = new Map<string, boolean>();
    for (const row of rows) {
      s.cursor = row.id;
      if (!privacy.has(row.cwd)) privacy.set(row.cwd, isPrivate(row.cwd));
      if (privacy.get(row.cwd)) continue;
      const ref = `inbox#${row.id}`;
      for (const clause of candidateSentences(row.text)) {
        const seen = s.captured.find((c) => nearDuplicate(c.clause, clause));
        if (seen) {
          if (seen.ref !== ref) seen.repeats++;
          continue;
        }
        let repeats = 1;
        if (!MARKER.test(clause)) {
          if (!NEGATION.test(clause)) continue;
          const p = s.pending.find((x) => nearDuplicate(x.clause, clause) && Math.abs(row.at - Date.parse(x.firstAt)) <= LEARN_REPEAT_WINDOW_MS);
          if (!p) {
            s.pending.push({ clause, refs: [ref], firstAt: new Date(row.at).toISOString() });
            continue;
          }
          if (p.refs.includes(ref)) continue;
          s.pending = s.pending.filter((x) => x !== p);
          repeats = p.refs.length + 1;
        }
        if (s.captured.filter((c) => c.key === row.project && day(c.at) === day(at)).length >= LEARN_DAILY_CAP) continue;
        try {
          const note = await fileNote(clause, row, now);
          s.captured.push({ ref, key: row.project, ...note, clause, at, repeats });
          out.captured++;
        } catch (err) {
          out.errors.push(`learn from ${ref} (project ${row.project}): ${msg(err)}`);
        }
      }
    }
    s.captured = s.captured.slice(-CAPTURED_MAX);
    s.pending = s.pending.slice(-PENDING_MAX);
    writeLearn(s);
    return out;
  } finally {
    running = false;
  }
}
