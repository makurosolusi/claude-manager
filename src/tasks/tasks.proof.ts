import type { Database } from "bun:sqlite";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { entries } from "../managers/subagent.read.ts";
import type { GitCheck } from "./tasks.git.ts";

// What the host itself saw of a finished owner request (tasks.finish.ts): the main branch holds what its helpers edited, or the
// chat's manager answered him. Report text, a manager's "ok" and a commit hash somebody named are no proof of either.

/** Temporary folders: an edit there, outside the project, is not an edit of the project. */
const SCRATCH = /^(?:\/private)?\/(?:tmp|var\/folders)\//;
/** Most of a chat's transcript read back to find the last answer. */
const TAIL_MAX = 1024 * 1024;

/** The files of a run that belong to the project at `cwd`, as absolute paths. */
export function projectFiles(cwd: string, files: readonly string[]): string[] {
  return files.map((f) => resolve(cwd, f)).filter((f) => f.startsWith(`${cwd}/`) || !SCRATCH.test(f));
}

export interface EditRun { cwd: string; files: string[]; commits: string[]; startedAt: number }

/**
 * True when the main branch holds the edits of at least one run. A file in a worktree of the project stands for the same file of the
 * main checkout only when the run's own commits are all merged: without that, somebody else's change to that file would count.
 */
export async function changeInMain(git: Pick<GitCheck, "merged" | "cleanInBase">, runs: readonly EditRun[]): Promise<boolean> {
  for (const r of runs) {
    const trees = `${r.cwd}/.claude/worktrees/`;
    const files = r.files.map((f) => (f.startsWith(trees) ? `${r.cwd}/${f.slice(trees.length).replace(/^[^/]*\//, "")}` : f));
    if (r.files.some((f) => f.startsWith(trees))) {
      let merged = r.commits.length > 0;
      for (const sha of r.commits) if (!(merged = merged && (await git.merged(r.cwd, sha)))) break;
      if (!merged) continue;
    }
    if (await git.cleanInBase(r.cwd, [...new Set(files)], r.startedAt)) return true;
  }
  return false;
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

/**
 * When the manager of the chat at `path` last said something that no tool call of its own followed; null when there is none. A helper's
 * text (a sidechain), a message into the chat and an API error are not the manager's answer.
 */
export function lastAnswer(path: string): number | null {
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
  let at: number | null = null;
  for (const e of entries(text, from > 0)) {
    if (e.type !== "assistant" || e.isSidechain === true || e.isApiErrorMessage === true || e.message?.model === "<synthetic>") continue;
    for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (b?.type === "tool_use") at = null;
      else if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) at = Date.parse(e.timestamp) || null;
    }
  }
  return at;
}
