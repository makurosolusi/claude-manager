import type { Todo } from "./todo.ts";

const DUE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Returns the date when `s` is a real YYYY-MM-DD date, else null. */
export function parseDue(s: string): string | null {
  if (!DUE_RE.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** Today as YYYY-MM-DD (UTC). */
export function today(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** True when the todo is open and its due date is before today. */
export function isOverdue(todo: Todo, now: Date): boolean {
  return !todo.done && todo.due !== undefined && todo.due < today(now);
}
