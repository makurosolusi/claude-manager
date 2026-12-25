import type { Database } from "bun:sqlite";
import { movedTimes } from "../tasks/tasks.store.ts";
import type { Task } from "../tasks/tasks.types.ts";
import type { BoardTask } from "./board.types.ts";

/**
 * The stored tasks as the board reads them, their times read at once. Unreadable history: no times, never a wrong age, and the
 * board still answers.
 */
export function boardTasks(db: Database | null, rows: readonly Task[], failed: (err: unknown) => void): BoardTask[] {
  let moved: Map<number, number> | null = null;
  try {
    moved = db ? movedTimes(db, rows.map((r) => r.id)) : null;
  } catch (err) {
    failed(err);
  }
  return rows.map((x) => ({
    id: x.id, title: x.title, status: x.status, priority: x.priority, assigneeName: x.assigneeName, assigneeRole: x.assigneeRole, why: x.why, doneAt: x.doneAt, unverified: x.unverified,
    ...(moved ? { createdAt: x.createdAt, movedAt: moved.get(x.id) } : {}),
  }));
}
