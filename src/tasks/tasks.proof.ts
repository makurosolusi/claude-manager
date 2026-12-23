import type { Database } from "bun:sqlite";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { entries } from "../managers/subagent.read.ts";
import { parseNotification } from "../web/lib/workspace.notify.ts";
import { asksIn, plainText } from "./questions.detect.ts";
import type { GitCheck } from "./tasks.git.ts";

// What the host itself saw of a finished owner request (tasks.finish.ts): the main branch holds what its helpers edited, or the
// chat's manager answered him. Report text, a manager's "ok" and a commit hash somebody named are no proof of either.

/** Most of a chat's transcript read back to find the last answer. */
const TAIL_MAX = 1024 * 1024;
/** A text that ends in a question mark, closing marks aside. */
const ENDS_ASKING = /\?[\s)\]"'”’]*$/;

/** The files of a run that lie in the project at `cwd`, as absolute paths; a note elsewhere or a sibling repository is not its work. */
export function projectFiles(cwd: string, files: readonly string[]): string[] {
  return files.map((f) => resolve(cwd, f)).filter((f) => f.startsWith(`${cwd}/`));
}

const treesOf = (cwd: string) => `${cwd}/.claude/worktrees/`;
/** The file of the main checkout that `file` stands for: itself, unless it lies in a worktree of the project. */
const inMain = (cwd: string, file: string) => (file.startsWith(treesOf(cwd)) ? `${cwd}/${file.slice(treesOf(cwd).length).replace(/^[^/]*\//, "")}` : file);
/** The folder of the worktree that `file` lies in; null when it lies in none. */
export const treeOf = (cwd: string, file: string): string | null => (file.startsWith(treesOf(cwd)) ? treesOf(cwd) + file.slice(treesOf(cwd).length).split("/")[0] : null);

/**
 * For a run with no commit of its own whose worktree is removed, so git has nothing to say about the old paths: true when the main
 * branch changed every one of the same files since the run started, and no unmerged branch still holds work on them.
 */
export async function removedTreeInMain(git: Pick<GitCheck, "allInBase" | "unmerged" | "unignored">, cwd: string, files: readonly string[], sinceMs: number): Promise<boolean> {
  const mine = projectFiles(cwd, files);
  const trees = mine.flatMap((f) => treeOf(cwd, f) ?? []);
  if (!trees.length || trees.some((t) => existsSync(t))) return false;
  const mapped = await git.unignored(cwd, [...new Set(mine.map((f) => inMain(cwd, f)))]);
  return mapped.length > 0 && !(await git.unmerged(cwd, mapped, sinceMs)) && git.allInBase(cwd, mapped, sinceMs);
}

/** The project files the older clean-and-merged rule is asked about: not the gitignored ones. A worktree's files always count. */
export async function countedFiles(git: Pick<GitCheck, "unignored">, cwd: string, files: readonly string[]): Promise<string[]> {
  const mine = projectFiles(cwd, files);
  const inTree = mine.filter((f) => f.startsWith(treesOf(cwd)));
  const rest = mine.filter((f) => !f.startsWith(treesOf(cwd)));
  return [...inTree, ...(rest.length ? await git.unignored(cwd, rest) : [])];
}

export interface EditRun { cwd: string; files: string[]; commits: string[]; startedAt: number }

/**
 * True when the main branch holds all the edits of at least one run, false when of none, null when no run edited a file that git
 * keeps. A file in a worktree of the project stands for the same file of the main checkout only when the run has commits of its
 * own and all of them are merged: without that, somebody else's change to that file would count.
 */
export async function changeInMain(git: Pick<GitCheck, "merged" | "ownCommit" | "allInBase" | "unignored">, runs: readonly EditRun[]): Promise<boolean | null> {
  let edited = false;
  for (const r of runs) {
    const trees = treesOf(r.cwd);
    const mapped = r.files.map((f) => inMain(r.cwd, f));
    const files = await git.unignored(r.cwd, [...new Set(mapped)]);
    if (!files.length) continue;
    edited = true;
    if (r.files.some((f) => f.startsWith(trees))) {
      let own = 0;
      let merged = true;
      for (const sha of r.commits) {
        if (!(await git.ownCommit(r.cwd, sha, r.startedAt, files))) continue;
        own++;
        if (!(merged = await git.merged(r.cwd, sha))) break;
      }
      if (!own || !merged) continue;
    }
    if (await git.allInBase(r.cwd, files, r.startedAt)) return true;
  }
  return edited ? false : null;
}

const SAID_TABLE = "CREATE TABLE IF NOT EXISTS task_owner_said (manager_id TEXT PRIMARY KEY, at INTEGER NOT NULL)";

/** Notes that he wrote in this chat: every message of his, also a question or a plain "ok" that the inbox skips. */
export function ownerSaid(db: Database, managerId: string, at: number): void {
  db.run(SAID_TABLE);
  db.run("INSERT INTO task_owner_said (manager_id, at) VALUES (?, ?) ON CONFLICT(manager_id) DO UPDATE SET at = MAX(at, excluded.at)", [managerId, at]);
}

/** When he last wrote in this chat, as far as the host saw; 0 when never. */
export function lastSaid(db: Database, managerId: string): number {
  db.run(SAID_TABLE);
  return db.query<{ at: number | null }, [string, string]>(`SELECT MAX(at) AS at FROM (SELECT at FROM task_owner_said WHERE manager_id = ?
    UNION ALL SELECT at FROM task_inbox WHERE manager_id = ?)`).get(managerId, managerId)?.at ?? 0;
}

/** Something that went into a turn: a helper's end notification (`agent`), or a message by its transcript ids. */
interface Input { agent: string | null; uuids: string[] }
/** One turn of the chat: what began it, what arrived while it ran, and the manager's last words in it. */
export interface Turn { inputs: Input[]; text: string | null; at: number }

const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n") : "");

const inputOf = (content: unknown, ...ids: unknown[]): Input =>
  ({ agent: parseNotification(textOf(content))?.taskId ?? null, uuids: ids.filter((x): x is string => typeof x === "string") });

/**
 * The turns in the tail of the transcript at `path`. A helper's text (a sidechain) is left out, and a turn that an API error or his
 * interrupt broke off has no words.
 */
export function readTurns(path: string): Turn[] {
  const fd = openSync(path, "r");
  let text: string;
  let from: number;
  try {
    const size = fstatSync(fd).size;
    from = Math.max(0, size - TAIL_MAX);
    const buf = Buffer.alloc(size - from);
    text = buf.subarray(0, readSync(fd, buf, 0, buf.length, from)).toString("utf8");
  } finally {
    closeSync(fd);
  }
  const turns: Turn[] = [];
  let over = false;
  for (const e of entries(text, from > 0)) {
    if (e.isSidechain === true) continue;
    const turn = turns.at(-1);
    if (e.type === "attachment" && e.attachment?.type === "queued_command") {
      turn?.inputs.push(inputOf(e.attachment.prompt, e.attachment.source_uuid, e.uuid));
    } else if (e.type === "user") {
      const c = e.message?.content;
      if (Array.isArray(c) && c.some((b) => b?.type === "tool_result")) continue;
      // A row Claude Code adds inside a turn (a skill's text) has no origin and comes before the turn ended.
      if (e.isMeta === true && e.origin === undefined && !over) continue;
      if (turn && textOf(c).startsWith("[Request interrupted")) turn.text = null;
      turns.push({ inputs: [inputOf(c, e.uuid)], text: null, at: 0 });
      over = false;
    } else if (e.type === "assistant") {
      over = e.message?.stop_reason === "end_turn";
      if (!turn) continue;
      if (e.isApiErrorMessage === true) turn.text = null;
      else if (e.message?.model !== "<synthetic>") {
        const said = textOf(e.message?.content).trim();
        if (said) Object.assign(turn, { text: said, at: Date.parse(e.timestamp) || 0 });
      }
    }
  }
  return turns;
}

/** Whose end and whose messages a request's answer may follow. */
export interface Asked { last: string | null; agents: ReadonlySet<string>; messages: ReadonlySet<string> }

/**
 * When the manager last answered the request; null when it did not. Only two kinds of turn answer: the one that handled the end of
 * the request's last helper, and one he began with a message filed on the request. Anything else that went into such a turn (another
 * device, a schedule, a note on another task) takes it out, and words that end in a question to him are no answer.
 */
export function answerIn(turns: readonly Turn[], a: Asked): number | null {
  const his = (i: Input) => i.uuids.some((u) => a.messages.has(u));
  const ours = (i: Input) => his(i) || (i.agent !== null && a.agents.has(i.agent));
  const ended = (i: Input) => i.agent !== null && i.agent === a.last;
  const turn = turns.findLast((t) => (his(t.inputs[0]!) || t.inputs.some(ended)) && t.inputs.every(ours));
  if (!turn?.text || ENDS_ASKING.test(plainText(turn.text)) || asksIn(turn.text).length) return null;
  return turn.at || null;
}
