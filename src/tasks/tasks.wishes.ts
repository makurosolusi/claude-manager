import type { Database } from "bun:sqlite";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { CliError } from "../cli.error.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { stripPointing } from "./pointing.line.ts";
import { cleanText } from "./tasks.owner.ts";
import { getTask } from "./tasks.store.ts";
import { isOwnerRequest } from "./tasks.sync.ts";
import { OPEN_STATUSES, taskRef, type Task } from "./tasks.types.ts";

// The separate things one request asks for (docs/plans/nothing-forgotten-t2061.md, R8): a request closes as done only when each
// has an answer, so no part of it goes unseen.

export const WISHES_MAX = 12;
const WISH_MIN = 3;
const WISH_MAX = 160;
const NOTE_MAX = 300;
/** His words on a request without a list may be this long before a list must be given. */
const UNLISTED_MAX = 400;

const WISH_STATES = ["done", "dropped", "moved"] as const;
export interface Wish { n: number; text: string; state: "open" | (typeof WISH_STATES)[number]; note: string | null; at: number | null; by: string | null }
/** One answer of a close: `n` settles a wish of the list, `text` adds one and settles it. */
export interface WishAnswer { n?: number; text?: string; state: (typeof WISH_STATES)[number]; note?: string; to?: number }

const LINES_HELP = `wishes must be a list of 1 to ${WISHES_MAX} lines of ${WISH_MIN} to ${WISH_MAX} characters, each one thing he asked for`;
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

export const wishesOf = (db: Database, id: number): Wish[] =>
  db.query<Wish, [number]>("SELECT n, text, state, note, at, by FROM task_wishes WHERE task_id = ? ORDER BY n").all(id);

export const openWishes = (db: Database, id: number): Wish[] => wishesOf(db, id).filter((w) => w.state === "open");

/** The given lines cleaned and masked, the same one once; a 400 for anything else. */
export function checkWishes(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length) throw new CliError(LINES_HELP);
  const lines = new Set(raw.map((x) => {
    const line = typeof x === "string" ? flat(x) : "";
    if (line.length < WISH_MIN || line.length > WISH_MAX) throw new CliError(LINES_HELP);
    return redactSecrets(line);
  }));
  if (lines.size > WISHES_MAX) throw new CliError(LINES_HELP);
  return [...lines];
}

const insert = (db: Database, id: number, n: number, text: string, by: string, at: number): void => {
  db.run("INSERT INTO task_wishes (task_id, n, text, by, at) VALUES (?,?,?,?,?)", [id, n, text, by, at]);
};

/** Appends the lines the list does not have yet. */
export function addWishes(db: Database, id: number, texts: readonly string[], by: string, at: number): void {
  const have = wishesOf(db, id);
  const fresh = texts.filter((t) => !have.some((w) => w.text === t));
  if (have.length + fresh.length > WISHES_MAX) throw new CliError(`${taskRef(id)} would have more than ${WISHES_MAX} wishes; join what belongs together`);
  const last = have.at(-1)?.n ?? 0;
  fresh.forEach((t, i) => insert(db, id, last + 1 + i, t, by, at));
}

/**
 * What a merge writes on the list of the request `into`: the given lines, or without them his own words as one more wish when a list
 * is there. `old` = the request has a part that the merged words are not, so a new list begins with its title.
 */
export function mergeWishes(db: Database, into: Task, m: { texts: readonly string[] | null; rows: readonly { text: string }[]; old: boolean }, by: string, at: number): void {
  const have = wishesOf(db, into.id);
  if (m.texts) {
    if (!isOwnerRequest(into)) throw new CliError(`wishes belong to a request of the owner; ${taskRef(into.id)} is none`);
    const title = !have.length && m.old ? [redactSecrets(flat(into.title)).slice(0, WISH_MAX)] : [];
    addWishes(db, into.id, [...new Set([...title, ...m.texts])], by, at);
    return;
  }
  if (!have.length) return;
  const line = redactSecrets(flat(m.rows.map((r) => ownWords(r.text)).join(" "))).slice(0, WISH_MAX).trim();
  // Past the limit too: leaving his words out would lose them unseen.
  if (line.length >= WISH_MIN && !have.some((w) => w.text === line)) insert(db, into.id, have.at(-1)!.n + 1, line, by, at);
}

/** His words without the reply quote, the pointing line and picture marks. */
const ownWords = (text: string): string => withoutMarks(stripPointing(text)).trim();

/** True for a request without a list whose words are long or came in two or more messages. */
export function mustList(db: Database, id: number): boolean {
  const task = getTask(db, id);
  if (!task || !isOwnerRequest(task) || wishesOf(db, id).length) return false;
  const said = db.query<{ text: string }, [number]>("SELECT text FROM task_inbox WHERE task_id = ?").all(id).map((r) => ownWords(r.text)).filter(Boolean);
  return said.length > 1 || (said[0]?.length ?? 0) > UNLISTED_MAX;
}

/** Why the wish `to` cannot move there, or null. */
function cannotMove(db: Database, from: Task, to: number): string | null {
  const target = getTask(db, to);
  if (!target) return "it does not exist";
  if (target.project !== from.project) return "it belongs to another project";
  for (let t: Task | null = target; t; t = t.parentId === null ? null : getTask(db, t.parentId)) {
    if (t.id === from.id) return "it is this request or a step of it";
  }
  return OPEN_STATUSES.includes(target.status) ? null : `it is ${target.status}`;
}

/** Writes the answers of one close; any answer that is not right is a 400 and, inside the caller's transaction, nothing stays. */
export function settleWishes(db: Database, id: number, answers: readonly WishAnswer[], by: string, at: number): void {
  if (!Array.isArray(answers)) throw new CliError("wishes must be a list of answers");
  const task = getTask(db, id)!;
  const answered = new Set<number>();
  for (const a of answers) {
    const list = wishesOf(db, id);
    if (!a || !WISH_STATES.includes(a.state)) throw new CliError(`each wish needs a state: ${WISH_STATES.join(", ")}`);
    if ((a.n === undefined) === (a.text === undefined)) throw new CliError("each wish answer needs either `n` or `text`");
    let n = a.n;
    if (n === undefined) {
      const [text] = checkWishes([a.text]);
      n = list.find((w) => w.text === text)?.n;
      if (n === undefined) {
        addWishes(db, id, [text!], by, at);
        n = wishesOf(db, id).at(-1)!.n;
      }
    }
    const wish = wishesOf(db, id).find((w) => w.n === n);
    if (!wish) throw new CliError(`${taskRef(id)} has no wish ${n}`);
    if (answered.has(wish.n)) throw new CliError(`wish ${wish.n} is answered twice`);
    if (wish.state !== "open") throw new CliError(`wish ${wish.n} is answered already`);
    answered.add(wish.n);
    let note = a.note === undefined || a.note === "" ? null : redactSecrets(cleanText(a.note, "note", NOTE_MAX, true));
    if (a.state === "dropped" && !note) throw new CliError(`wish ${wish.n} is dropped without a reason; give \`note\``);
    if (a.state === "moved") {
      if (!Number.isSafeInteger(a.to)) throw new CliError(`wish ${wish.n} is moved without \`to\`; give the number of the open task that has it now`);
      const why = cannotMove(db, task, a.to!);
      if (why) throw new CliError(`wish ${wish.n} cannot move to ${taskRef(a.to!)}: ${why}`);
      note = note ? `moved to ${taskRef(a.to!)}: ${note}` : `moved to ${taskRef(a.to!)}`;
    }
    db.run("UPDATE task_wishes SET state = ?, note = ?, at = ?, by = ? WHERE task_id = ? AND n = ?", [a.state, note, at, by, id, wish.n]);
  }
}
