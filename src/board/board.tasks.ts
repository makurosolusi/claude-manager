import type { Database } from "bun:sqlite";
import { movedTimes, taskOrigins } from "../tasks/tasks.store.ts";
import type { Task } from "../tasks/tasks.types.ts";
import type { BoardTask } from "./board.types.ts";

/**
 * The stored tasks as the board reads them, their times and origins read at once. Unreadable history or origins: left out, never
 * a wrong one, and the board still answers.
 */
export function boardTasks(db: Database | null, rows: readonly Task[], failed: (err: unknown) => void): BoardTask[] {
  let moved: Map<number, number> | null = null;
  try {
    moved = db ? movedTimes(db, rows.map((r) => r.id)) : null;
  } catch (err) {
    failed(err);
  }
  let origins: ReturnType<typeof taskOrigins> | null = null;
  try {
    origins = db ? taskOrigins(db, rows.map((r) => r.id)) : null;
  } catch (err) {
    failed(err);
  }
  return rows.map((x) => ({
    ...(origins?.has(x.id) ? { from: origins.get(x.id) } : {}),
    id: x.id, title: x.title, status: x.status, priority: x.priority, assigneeName: x.assigneeName, assigneeRole: x.assigneeRole, why: x.why, doneAt: x.doneAt, unverified: x.unverified,
    ...(moved ? { createdAt: x.createdAt, movedAt: moved.get(x.id) } : {}),
  }));
}
