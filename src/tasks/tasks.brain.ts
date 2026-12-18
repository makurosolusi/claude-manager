import { statSync } from "node:fs";
import { BRAIN_CAPS, type BrainItem } from "../brain/brain.types.ts";
import { brainFile } from "../brain/brain.paths.ts";
import { readBrain, readHistory } from "../brain/brain.store.ts";
import { brainHandlers } from "../host/host.brain.verbs.ts";
import type { HandlerContext } from "../host/host.socket.ts";
import { bestContained } from "./tasks.link.ts";
import { fire, type SyncCtx } from "./tasks.sync.ts";
import { getTask, listTasks, updateFields, upsertTask } from "./tasks.store.ts";
import { OPEN_STATUSES, TASK_TITLE_MAX, isOpen } from "./tasks.types.ts";

// Brain open tasks as task rows (plan §8 E11, §18.11): a new item is a backlog task (unless an open task of the project already
// matches it), a title change is a field change, an item marked done completes its task and a removed one cancels it.

/** History lines read to tell a `done` item from a removed one. */
const BRAIN_HISTORY_SCAN = 200;
/** Who the ticker writes to a brain as: a non-owner actor whose history session reads "tasks". */
export const TASKS_BRAIN_BY = "manager:tasks";
/** `brain.item` never reads its connection context; the ticker has none. */
const NO_CTX: HandlerContext = { conn: {}, push: () => undefined, onClose: () => undefined };

/** brain.md's mtime, or null when the project has no brain yet. */
function mtimeOf(key: string): number | null {
  try {
    return Math.floor(statSync(brainFile(key)).mtimeMs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`stat brain of ${key}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Marks brain item `id` done through the `brain.item` verb's own write; a no-op when the item is gone already. The writer is the
 * non-owner actor `manager:tasks` (history source "brain-update", session "tasks"), never the owner.
 */
export function brainItemDone(key: string, id: string): void {
  if (!readBrain(key).sections.tasks.some((i) => i.id === id)) return;
  const item = brainHandlers({ now: Date.now, checkpoint: () => ({ queued: false, reason: "not from tasks" }) })["brain.item"]!;
  item({ key, id, action: "done", by: TASKS_BRAIN_BY }, NO_CTX);
}

/** Items stamped (ISO `at`) at or after this are from a build that writes the `cont` marker; the day this change ships. */
export const CONT_MARKER_SINCE = "2026-12-19T00:00:00.000Z";
/** A card of a continuation is cancelled only while nobody has started it. */
const UNSTARTED = new Set(["backlog", "todo"]);
const idNum =(id: string) => Number(id.slice(1));

/**
 * True for the tail of a split note: it carries `cont`, or (a note split before the marker existed) it follows the item with the
 * previous id, written in the same moment and session, starts in lowercase, and the item before it is long: a note is only split
 * when it overflows, so its first piece fills most of the cap, while two short items added in one put are separate tasks. The legacy
 * check only looks at items written before CONT_MARKER_SINCE: from then on a split always writes `cont`, so its absence means "not a tail".
 */
export function isContinuation(it: BrainItem, items: readonly BrainItem[]): boolean {
  if (it.cont) return true;
  if (it.at >= CONT_MARKER_SINCE) return false;
  const prev = items.find((p) => idNum(p.id) === idNum(it.id) - 1);
  return !!prev && prev.at === it.at && prev.session === it.session && /^\p{Ll}/u.test(it.text) && prev.text.length > BRAIN_CAPS.itemChars / 2;
}

/** Folds the brain of project `key` (cwd = a manager's) when brain.md changed since the last fold. */
export async function syncBrain(s: SyncCtx, key: string, cwd: string): Promise<void> {
  const mtime = mtimeOf(key);
  const seen = s.db.query<{ mtime: number }, [string]>("SELECT mtime_ms AS mtime FROM task_brain WHERE project = ?").get(key)?.mtime ?? null;
  if (mtime === null || mtime === seen) return;
  const items = readBrain(key).sections.tasks;
  const rows = s.db.query<{ id: number; extId: string }, [string]>("SELECT id, ext_id AS extId FROM tasks WHERE source = 'brain' AND scope = ?").all(key);
  const byExt = new Map(rows.map((r) => [r.extId, r.id]));
  const now = s.now();
  const others = listTasks(s.db, { project: key, status: [...OPEN_STATUSES], limit: 200 }).items.filter((t) => t.source !== "brain");
  for (const it of items) {
    const title = it.text.slice(0, TASK_TITLE_MAX);
    const id = byExt.get(it.id);
    if (isContinuation(it, items)) {
      // A fragment of a longer note is no task: cancel a card an earlier version made of it.
      if (id !== undefined && UNSTARTED.has(getTask(s.db, id)!.status)) await fire(s, id, { kind: "deleted" }, "brain");
      continue;
    }
    if (id !== undefined) {
      updateFields(s.db, id, { title }, "brain", now);
      continue;
    }
    if (bestContained(others, it.text)) continue; // already tracked by an open task of the project (§18.11)
    upsertTask(s.db, { project: key, cwd, scope: key, title, source: "brain", extId: it.id, status: "backlog" }, "brain", now);
  }
  const live = new Set(items.map((i) => i.id));
  const gone = rows.filter((r) => !live.has(r.extId) && isOpen(getTask(s.db, r.id)!.status));
  if (gone.length) {
    const done = new Set(readHistory(key, BRAIN_HISTORY_SCAN).flatMap((l) => l.ops.flatMap((o) => (o.op === "done" ? [o.id] : []))));
    for (const r of gone) await fire(s, r.id, done.has(r.extId) ? { kind: "completed" } : { kind: "deleted" }, "brain");
  }
  s.db.run("INSERT INTO task_brain (project, mtime_ms) VALUES (?, ?) ON CONFLICT(project) DO UPDATE SET mtime_ms = excluded.mtime_ms", [key, mtime]);
}
