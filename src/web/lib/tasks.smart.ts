// The rules of the Tasks card (docs/plans/smart-request-cards.md, part C): sections, order, how long a task has lain and the one
// obvious move. Pure; the words and the drawing are elsewhere.
import type { Step, StepState } from "../../board/board.types.ts";
import type { RequestState } from "../../tasks/requests.types.ts";
import type { TaskStatus } from "../../tasks/tasks.types.ts";
import { stillOf, type Still } from "./requests.smart.ts";

/** In the order the card lists them. */
export const TASK_SECTIONS = ["stuck", "check", "doing", "next", "done"] as const;
export type TaskSection = (typeof TASK_SECTIONS)[number];

const SECTION_OF: Record<StepState, TaskSection> = { blocked: "stuck", review: "check", doing: "doing", next: "next", done: "done" };

/** One task of the card. `cancelled` and `endedAt` are only of finished ones. */
export interface TaskItem {
  step: Step;
  cancelled?: boolean;
  endedAt?: number | null;
}

export const taskSection = (i: TaskItem): TaskSection => SECTION_OF[i.step.state];

const moved = (i: TaskItem) => i.step.movedAt ?? 0;
const WITHIN: Record<TaskSection, (a: TaskItem, b: TaskItem) => number> = {
  stuck: (a, b) => moved(a) - moved(b),
  check: (a, b) => moved(b) - moved(a),
  doing: (a, b) => moved(b) - moved(a),
  // The board's order stays: by priority, then oldest.
  next: () => 0,
  done: (a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0),
};

export function taskOrder(items: readonly TaskItem[]): TaskItem[] {
  const rank = (i: TaskItem) => TASK_SECTIONS.indexOf(taskSection(i));
  return [...items].sort((a, b) => rank(a) - rank(b) || WITHIN[taskSection(a)](a, b));
}

/** The request state that ages the same way, so tasks and requests share one rule for the still-time. */
const AS_REQUEST: Record<TaskSection, RequestState> = { stuck: "stuck", check: "checking", doing: "working", next: "next", done: "done" };

/** The fixed slot; undefined when the host sends no time. */
export function taskStill(i: TaskItem, now: number): Still | undefined {
  const made = i.step.createdAt;
  return stillOf({ state: AS_REQUEST[taskSection(i)], movedAt: i.step.movedAt, askedAt: made ?? 0, closedAt: made === undefined ? null : (i.endedAt ?? null) }, now);
}

/** The task number of a step id (`T-12` or `12`); null for anything else, which takes no action. */
export function taskNumber(id: string): number | null {
  const n = Number(/^(?:T-)?(\d+)$/.exec(id)?.[1]);
  return n || null;
}

export interface TaskMove {
  act: "continue" | "accept";
  from: TaskStatus;
  to: TaskStatus;
}

/**
 * The one obvious move. Only "blocked" and "review" say the task's exact status (a "next" or running step may stand in several),
 * and the host moves a task only from the status it has.
 */
export function taskMove(step: Pick<Step, "id" | "state">): TaskMove | null {
  if (!taskNumber(step.id)) return null;
  if (step.state === "blocked") return { act: "continue", from: "blocked", to: "todo" };
  if (step.state === "review") return { act: "accept", from: "review", to: "done" };
  return null;
}
