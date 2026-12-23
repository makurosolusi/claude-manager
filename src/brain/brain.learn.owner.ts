import { Database } from "bun:sqlite";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { appendAlert } from "../alerts/alerts.queue.ts";
import { maskText } from "../claude/secret.mask.ts";
import { isDeliveredPrompt, ORDER_PROMPT_MAX_CHARS, stripPasted } from "../policy/policy.orders.detect.ts";
import { isPrivate } from "../projects/projects.private.ts";
import { tasksDir } from "../tasks/tasks.db.ts";
import { mutateGlobal, PROJECT_SPECIFIC } from "./brain.global.store.ts";
import { addNote } from "./brain.memory.ts";
import { BRAIN_FILE_MODE, brainRoot, ensureBrainRoot } from "./brain.paths.ts";
import { isOwnerRule, profileRefusal } from "./brain.profile.ts";
import { nearDuplicate, normalizeText } from "./brain.score.ts";

// Owner signal capture (T-510 task A): the owner's lasting preferences and corrections, taken from his own messages in the
// task inbox with no model call. A sentence with a lasting marker ("from now on", "jangan lagi") or a negation he repeats
// becomes a note: a general one a global candidate whose evidence is his verbatim sentence (so it activates as
// "owner-words"), a project-specific one a project note. The notes compete in the existing budgets, but a lasting general rule he
// has to repeat is pinned for him (T-1152), so it becomes one of the "Owner's rules", and his manager is told to find out why it
// did not hold. Only this scan pins for him, only what `mayPin` allows; a manager still can't (`pinNote`), and his unpin holds.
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
/** He says that he keeps saying it: a word for "again and again" and one for telling, so a bug that keeps coming back is no rule. */
const AGAIN = /\b(?:berulang kali|berkali-kali|berapa kali|terus mengingatkan|sudah sering|again and again|how many times)\b/i;
const TELLING = /\b(?:bilang|katakan|ingatkan|mengingatkan|mengulang|minta|jelaskan|sampaikan|jangan|harus|say|said|tell|told|remind|reminded|repeat|repeated|ask|asked|explain|explained|don'?t|must)\b/i;
const complains = (s: string) => AGAIN.test(s) && TELLING.test(s);
const lasting = (s: string) => MARKER.test(s) || complains(s);
/** Words of a standing permission or a removal: such a rule is kept as a note, but only he can pin it. */
const PERMITS = /\b(?:push|merge|release|rilis|publish|deploy|hapus|delete|remove|izin\w*|allow\w*|permission\w*|approve\w*|setujui)\b/i;
const QUOTED = /["“”«»]/;
/** The longest quote of his sentence in the line to his manager. */
const TOLD_QUOTE_MAX = 90;
const NEGATION = /\b(?:no|not|never|don'?t|do not|jangan|tidak|bukan|gak|nggak|ga)\b/i;
const QUESTION = /\?\s*$|^(?:what|why|how|apa|apakah|kenapa|mengapa|bagaimana|gimana)\b/i;

export interface LearnCaptured { ref: string; key: string; scope: "global" | "project"; id: string; clause: string; at: string; repeats: number; /** His manager was told that he had to repeat it. */ told?: true; /** When the scan pinned it; it does so once. */ pinnedAt?: string }
export interface LearnPending { clause: string; refs: string[]; firstAt: string }
export interface LearnState { v: 1; cursor: number; captured: LearnCaptured[]; pending: LearnPending[] }
export interface LearnResult { captured: number; errors: string[] }

interface Row { id: number; managerId: string; project: string; cwd: string; text: string; at: number }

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
    return db.query<Row, (string | number)[]>(`SELECT id, manager_id AS managerId, project, cwd, text, at FROM task_inbox WHERE id > ? AND channel IN (${OWNER_CHANNELS.map(() => "?").join(",")}) ORDER BY id LIMIT ?`)
      .all(cursor, ...OWNER_CHANNELS, ROWS_PER_RUN);
  } catch (err) {
    throw new Error(`read the task inbox after #${cursor}: ${msg(err)}`, { cause: err });
  } finally {
    db?.close();
  }
}

/** The sentences of a message that may become a note: 12 to 200 chars, not a question ("how many times must I say" is a complaint), no secret or personal data. */
export function candidateSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim().replace(/\s+/g, " ")).filter((s) =>
    s.length >= LEARN_SENTENCE_MIN && s.length <= LEARN_SENTENCE_MAX && (!QUESTION.test(s) || complains(s)) && !maskText(s).masked && !profileRefusal(s));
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

/**
 * Whether the scan may pin the captured rule `c` that `row` repeats as `clause`: a lasting, general rule he typed himself. Not a
 * permission, a quote or pasted text, and not one the scan pinned before: when he unpins it, that holds.
 */
const mayPin = (c: LearnCaptured, clause: string, row: Row): boolean =>
  c.scope === "global" && !c.pinnedAt && lasting(c.clause) && [c.clause, clause].every((s) => !PERMITS.test(s) && !QUOTED.test(s))
  && row.text.length <= ORDER_PROMPT_MAX_CHARS && !isDeliveredPrompt(row.text) && candidateSentences(stripPasted(row.text)).includes(clause);

/** Pins the note of `c` if it still is his sentence word for word and he approved it; a note of somebody else that is merely close stays as it is. */
const pinRule = async (c: LearnCaptured): Promise<boolean> =>
  (await mutateGlobal((b) => {
    const n = b.items.find((i) => i.id === c.id);
    if (!n || n.pinned || normalizeText(n.text) !== normalizeText(c.clause) || !isOwnerRule({ ...n, pinned: true })) return false;
    n.pinned = true;
    return true;
  })).result;

/** Tells his manager, once per rule, that he had to say it again. The owner gets no message. */
function tellManager(c: LearnCaptured, managerId: string): void {
  if (c.told) return;
  const quote = c.clause.length > TOLD_QUOTE_MAX ? `${c.clause.slice(0, TOLD_QUOTE_MAX - 1)}…` : c.clause;
  appendAlert(managerId, { kind: "voice", text: `The owner had to repeat this: "${quote}" (note ${c.id}). Before you go on, find out why it did not hold and fix that cause; don't ask him about it.` });
  c.told = true;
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
          if (seen.ref === ref) continue;
          seen.repeats++;
          try {
            const pinnedToday = s.captured.some((c) => c.pinnedAt && day(c.pinnedAt) === day(at));
            if (!pinnedToday && mayPin(seen, clause, row) && (await pinRule(seen))) seen.pinnedAt = at;
            tellManager(seen, row.managerId);
          } catch (err) {
            out.errors.push(`repeat of ${seen.ref} in ${ref} (project ${row.project}): ${msg(err)}`);
          }
          continue;
        }
        let repeats = 1;
        if (!lasting(clause)) {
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
          const c: LearnCaptured = { ref, key: row.project, ...note, clause, at, repeats };
          s.captured.push(c);
          out.captured++;
          if (repeats > 1 || complains(clause)) tellManager(c, row.managerId);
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
