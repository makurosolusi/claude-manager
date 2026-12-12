import { isOverdue } from "./dates.ts";
import type { Page } from "./paginate.ts";
import type { Todo } from "./todo.ts";

const MAX_TEXT = 60;

/** Shortens long text with an ellipsis so rows stay on one line. */
export function truncate(text: string, max = MAX_TEXT): string {
  return text.length <= max ? text : text.slice(0, max - 3) + "...";
}

/** One row: `[ ] 3 text #tag (due 2026-01-02) OVERDUE`. */
export function formatTodo(todo: Todo, now: Date): string {
  const parts = [todo.done ? "[x]" : "[ ]", String(todo.id), truncate(todo.text)];
  for (const tag of todo.tags) parts.push(`#${tag}`);
  if (todo.due) parts.push(`(due ${todo.due})`);
  if (isOverdue(todo, now)) parts.push("OVERDUE");
  return parts.join(" ");
}

/** Rows of a page, then a `page 1/3 (23 total)` footer. */
export function formatPage(page: Page<Todo>, now: Date): string[] {
  if (page.total === 0) return ["no todos"];
  return [...page.items.map((t) => formatTodo(t, now)), `page ${page.page}/${page.pages} (${page.total} total)`];
}
