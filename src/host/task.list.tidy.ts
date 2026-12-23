import { mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";

// Claude Code re-sends a chat's whole task list again and again, so long-finished tasks are moved out of it (kept, in
// `tasks-done/`). Its layout is its own, not a contract: `<claudeDir>/tasks/<session id>/<n>.json` with `status`.

const DONE_AGE_MS = 60 * 60_000;
const SESSION_ID = /^[\w-]+$/;
const TASK_FILE = /^(\d+)\.json$/;
const said = new Set<string>();

function tidyOne(sessionId: string, now: number): void {
  const dir = join(claudeDir(), "tasks", sessionId);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return; // this chat has no task list
    throw err;
  }
  // Everything is read before anything moves: one unreadable file leaves the whole list as it is.
  const tasks = names.filter((n) => TASK_FILE.test(n)).map((name) => {
    const path = join(dir, name);
    const { status, blockedBy } = JSON.parse(readFileSync(path, "utf8")) as { status?: unknown; blockedBy?: unknown };
    return { name, path, n: Number.parseInt(name, 10), status, blockedBy: Array.isArray(blockedBy) ? blockedBy.map(String) : [], mtime: statSync(path).mtimeMs };
  });
  const highest = Math.max(...tasks.map((t) => t.n)); // new tasks are numbered on from it
  // A blocker that is gone would read as still open.
  const waitedFor = new Set(tasks.filter((t) => t.status !== "completed").flatMap((t) => t.blockedBy));
  const done = tasks.filter((t) => t.status === "completed" && t.n !== highest && !waitedFor.has(String(t.n)) && now - t.mtime > DONE_AGE_MS);
  if (!done.length) return;
  const to = join(claudeDir(), "tasks-done", sessionId);
  mkdirSync(to, { recursive: true });
  for (const t of done) renameSync(t.path, join(to, t.name));
}

/** Moves the finished tasks of these chats out of their lists. Never throws: a failure is logged once. */
export function tidyTaskLists(sessionIds: string[], log: (line: string) => void, now = Date.now()): void {
  for (const id of sessionIds.filter((s) => SESSION_ID.test(s))) {
    try {
      tidyOne(id, now);
    } catch (err) {
      const line = `task list of session ${id} not tidied: ${(err as Error).message}`;
      if (!said.has(line)) log(line);
      said.add(line);
    }
  }
}
