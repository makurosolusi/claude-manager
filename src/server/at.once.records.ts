// The records "answer at once" speaks from (docs/plans/answer-at-once-t2801.md): the board and the manager's last steps.
// Reads only; labels and descriptions are redacted.

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ToolUse } from "../host/chat.events.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { tasksDir } from "../tasks/tasks.db.ts";
import { hangingOf, type HangRow } from "../tasks/tasks.hanging.ts";
import type { Board, BoardLine, BoardState } from "../voice/at.once.types.ts";
import { speakable } from "./quick.facts.ts";

const OPEN_LINES = 10;
const DONE_LINES = 6;
const DONE_KEPT_MS = 48 * 60 * 60_000;
const LABEL_MAX = 60;
const STEPS_MAX = 6;
const STEP_MAX = 70;
const OWN_MAX = 3;
/** The open states that are the manager's to move, the one he hears of first at the front. */
const OWN_ORDER: BoardState["is"][] = ["doing", "checked", "begun", "stuck", "todo"];
/** A locked database is given up on, so the read stays within 150 ms. */
const DB_WAIT_MS = 50;

interface Named { id: number; title: string; label: string | null }
interface Done extends Named { doneAt: number }

/** Quotes and punctuation around a word are the sentence's, not the path's. */
const WRAPPED = /^(["'`([{<]*)(.*?)(["'`)\]}>.,;:!?]*)$/;
const WEB_ADDRESS = /^https?:\/\//i;
/** A plain word with a slash ("dan/atau", "24/7") has neither this beginning nor a file ending. */
const PATH_START = /^(\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/;
const FILE_END = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;

/** A path or a web address is no name to say aloud: only its last part, or its host, is kept. */
function shortName(word: string): string {
  const [, before, core, after] = WRAPPED.exec(word)!;
  let short = core!;
  if (WEB_ADDRESS.test(core!)) short = URL.canParse(core!) ? new URL(core!).hostname : core!;
  else if (/[/\\]/.test(core!) && (PATH_START.test(core!) || FILE_END.test(core!))) short = core!.split(/[/\\]/).filter(Boolean).at(-1) ?? core!;
  return `${before}${short}${after}`;
}

function labelOf({ title, label }: Pick<Named, "title" | "label">): string {
  const line = redactSecrets(label?.trim() || title).replace(/\S+/g, shortName).replace(/\s+/g, " ").trim();
  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;
}

function stateOf({ turn, status, until }: HangRow): BoardState {
  if (turn === "working") return { is: "doing" };
  if (turn === "until") return { is: "later", until: until! };
  if (turn === "owner") return { is: "his" };
  return { is: status === "in_progress" ? "begun" : status === "review" ? "checked" : status === "blocked" ? "stuck" : "todo" };
}

function boardOf(db: Database, managerId: string, now: number): Board {
  const labels = new Map(db.query<Named, [string]>("SELECT id, title, label FROM tasks WHERE manager_id = ?").all(managerId).map((t) => [t.id, t]));
  const open: BoardLine[] = hangingOf(db, { managerId, now }).rows
    .filter((r) => r.kind === "request")
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((r) => ({ id: r.id, label: labelOf({ title: r.title, label: labels.get(r.id)?.label ?? null }), state: stateOf(r) }));
  // A request as isOwnRequest (tasks.types.ts) has it.
  const done = db.query<Done, [string, number, number]>(
    `SELECT id, title, label, done_at AS doneAt FROM tasks WHERE manager_id = ? AND status = 'done' AND done_at >= ?
      AND source = 'owner' AND parent_id IS NULL AND (kind IS NULL OR kind IN ('', 'request')) ORDER BY done_at DESC LIMIT ?`,
  ).all(managerId, now - DONE_KEPT_MS, DONE_LINES);
  // `open` is newest first, and the sort keeps that inside one state.
  const own = open.filter((l) => OWN_ORDER.includes(l.state.is)).sort((a, b) => OWN_ORDER.indexOf(a.state.is) - OWN_ORDER.indexOf(b.state.is));
  return {
    lines: [...open.slice(0, OPEN_LINES), ...done.map((d): BoardLine => ({ id: d.id, label: labelOf(d), state: { is: "done", at: d.doneAt } }))],
    open: open.length,
    his: open.filter((l) => l.state.is === "his" || l.state.is === "later").length,
    own: own.slice(0, OWN_MAX),
  };
}

/** This chat's requests, read without writing; null when the database is missing or can't be read. */
export function readBoard(managerId: string, now: number, path = join(tasksDir(), "tasks.db")): Board | null {
  if (!existsSync(path)) return null;
  let db: Database | null = null;
  try {
    db = new Database(path, { readonly: true, strict: true });
    db.run(`PRAGMA busy_timeout = ${DB_WAIT_MS}`);
    return boardOf(db, managerId, now);
  } catch (err) {
    console.error(`at once: reading the board of ${managerId}: ${(err as Error).message}; going on without it`);
    return null;
  } finally {
    db?.close();
  }
}

/** The descriptions of the last tool calls, newest last; one said twice stands where it was said last. */
export function stepsOf(toolUses: ToolUse[]): string[] {
  const lines = toolUses.flatMap(({ input }) => {
    const said = (input as { description?: unknown } | null)?.description;
    const line = typeof said === "string" ? speakable(said.replace(/^\s*T-\d+\s*:\s*/i, ""), STEP_MAX) : null;
    return line ? [line] : [];
  });
  return lines.filter((line, i) => lines.lastIndexOf(line) === i).slice(-STEPS_MAX);
}
