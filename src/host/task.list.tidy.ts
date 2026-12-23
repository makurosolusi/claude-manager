import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { type FsResult, safeRead, safeReaddir, safeStat } from "./fs.safe.ts";

// Claude Code re-sends a chat's whole task list again and again, so long-finished tasks are moved out of it (kept, in
// `tasks-done/`). Its layout is its own, not a contract: `<claudeDir>/tasks/<session id>/<n>.json` with `status`.
// Claude's folder is not ours (it may sit on a slow mount), so it is read through fs.safe and moved off the main thread.

const DONE_AGE_MS = 60 * 60_000;
const SESSION_ID = /^[\w-]+$/;
const TASK_FILE = /^(\d+)\.json$/;
const said = new Set<string>();

function must<T>(r: FsResult<T>, path: string): T {
  if (r.ok) return r.value;
  throw new Error(`${path} can't be read (${r.reason}${r.code ? `, ${r.code}` : ""})`);
}

async function tidyOne(sessionId: string, now: number): Promise<void> {
  const dir = join(claudeDir(), "tasks", sessionId);
  const list = await safeReaddir(dir);
  if (!list.ok && list.reason === "missing") return; // this chat has no task list
  // Everything is read before anything moves: one unreadable file leaves the whole list as it is.
  const tasks = [];
  for (const { name } of must(list, dir).filter((e) => TASK_FILE.test(e.name))) {
    const path = join(dir, name);
    const { status, blockedBy } = JSON.parse(must(await safeRead(path), path)) as { status?: unknown; blockedBy?: unknown };
    tasks.push({ name, path, n: Number.parseInt(name, 10), status, blockedBy: Array.isArray(blockedBy) ? blockedBy.map(String) : [], mtime: must(await safeStat(path), path).mtimeMs });
  }
  const highest = Math.max(...tasks.map((t) => t.n)); // new tasks are numbered on from it
  // A blocker that is gone would read as still open.
  const waitedFor = new Set(tasks.filter((t) => t.status !== "completed").flatMap((t) => t.blockedBy));
  const done = tasks.filter((t) => t.status === "completed" && t.n !== highest && !waitedFor.has(String(t.n)) && now - t.mtime > DONE_AGE_MS);
  if (!done.length) return;
  const to = join(claudeDir(), "tasks-done", sessionId);
  await mkdir(to, { recursive: true });
  for (const t of done) await rename(t.path, join(to, t.name));
}

/** Moves the finished tasks of these chats out of their lists. Never throws: a failure is logged once. */
export async function tidyTaskLists(sessionIds: string[], log: (line: string) => void, now = Date.now()): Promise<void> {
  for (const id of sessionIds.filter((s) => SESSION_ID.test(s))) {
    try {
      await tidyOne(id, now);
    } catch (err) {
      const line = `task list of session ${id} not tidied: ${(err as Error).message}`;
      if (!said.has(line)) log(line);
      said.add(line);
    }
  }
}
