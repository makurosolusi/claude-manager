// The current task as a word set (branch, changed files, open tasks, checkpoint) and what it says about each note.
// Bounded and fail-open: a session start never waits on this for more than the git timeout.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckpointFile } from "../verify/verify.types.ts";
import { OPEN_PER_KEY, openTitles, readOpenSnapshot } from "../tasks/tasks.open.ts";
import type { MemoryItem } from "./brain.memory.types.ts";
import { brainDir } from "./brain.paths.ts";
import { isOwnerPending, taskRefs } from "./brain.pending.ts";
import { staleIds } from "./brain.refs.ts";
import { jaccard, normalizeText, words } from "./brain.score.ts";

const GIT_TIMEOUT_MS = 1000;
const MAX_PATHS = 50;
const MAX_TASKS = 20;
const MIN_WORD = 3;

/** Which project a set of notes belongs to; without it notes are tagged but neither ranked by task nor checked for stale refs. */
export interface NoteScope {
  key: string;
  cwd: string;
}

const wordsOfAll = (texts: readonly string[]) => new Set(texts.flatMap((t) => normalizeText(t).split(" ")).filter((w) => w.length >= MIN_WORD));
const warn = (what: string, err: unknown) => process.stderr.write(`claude-manager brain: ${what} skipped (${err instanceof Error ? err.message : String(err)})\n`);

/** Branch name and changed paths from one `git status`. */
function gitContext(cwd: string): string[] {
  const r = Bun.spawnSync(["git", "status", "--porcelain=v1", "-b"], { cwd, stdout: "pipe", stderr: "ignore", timeout: GIT_TIMEOUT_MS });
  if (r.exitCode !== 0) return [];
  const [head, ...files] = r.stdout.toString().split("\n");
  return [(head ?? "").replace(/^##\s*/, "").split("...")[0]!, ...files.slice(0, MAX_PATHS).map((l) => l.slice(3).split(" -> ").pop()!)];
}

/** Titles of this project's open tasks, from the host's snapshot (hooks never open tasks.db). */
const openTaskTitles = (s: NoteScope): string[] => openTitles("projects", s.key, MAX_TASKS, s.cwd);

function checkpointLines(key: string): string[] {
  const path = join(brainDir(key), "_checkpoint.json");
  if (!existsSync(path)) return [];
  const c = JSON.parse(readFileSync(path, "utf8")) as Partial<CheckpointFile>;
  return [...(c.openTasks ?? []), ...(c.refs ?? [])].filter((x): x is string => typeof x === "string");
}

/** Words of the current task: branch, git status paths, the project's open tasks and the checkpoint's tasks and refs. */
export function taskWords(s: NoteScope): Set<string> {
  const lines: string[] = [];
  for (const [what, read] of [["git context", () => gitContext(s.cwd)], ["open tasks", () => openTaskTitles(s)], ["checkpoint", () => checkpointLines(s.key)]] as const) {
    try {
      lines.push(...read());
    } catch (err) {
      warn(what, err);
    }
  }
  return wordsOfAll(lines);
}

/** Ids of every open task in the host's snapshot; null without one or when a list is cut short (a missing id then proves nothing). */
export function openTaskIds(): Set<string> | null {
  const snap = readOpenSnapshot();
  if (!snap) return null;
  const lists = [...Object.values(snap.managers), ...Object.values(snap.projects)];
  // A file from before `cut` says nothing about what it left out: there a full list counts as cut short.
  const short = snap.cut ? Object.values(snap.cut).some((byKey) => Object.keys(byKey).length > 0) : lists.some((l) => l.length >= OPEN_PER_KEY);
  return short ? null : new Set(lists.flat().map((t) => `T-${t.id}`));
}

/** `notes` with `stale` (a ref changed), `rel` (overlap of note words and refs with the task, 0-1) and, on a pending-on-owner note naming a task that is no longer open, `closed` set; unchanged without a scope. */
export function annotate(notes: MemoryItem[], s: NoteScope | null): MemoryItem[] {
  if (!s || !notes.length) return notes;
  try {
    const task = taskWords(s);
    const stale = staleIds(s.cwd, s.key, notes);
    const open = openTaskIds();
    return notes.map((n) => {
      const own = new Set([...words(n.text), ...wordsOfAll((n.refs ?? []).map((r) => r.p))]);
      const rel = jaccard(own, task);
      const closed = open && isOwnerPending(n.text) ? taskRefs(n.text).filter((t) => !open.has(t)) : [];
      return { ...n, ...(rel ? { rel } : {}), ...(stale.has(n.id) ? { stale: true as const } : {}), ...(closed.length ? { closed } : {}) };
    });
  } catch (err) {
    warn("note relevance", err);
    return notes;
  }
}
