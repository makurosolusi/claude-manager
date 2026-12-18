// The board reads each status column on its own: one page per column, so a busy Review or Done never crowds Backlog out.
import type { TaskListItem, TaskPage, TaskStatus } from "../../tasks/tasks.types.ts";
import { BOARD_COLUMNS, mergeFirstPage, type TaskFilters } from "./tasks.view.ts";

/** Cards a column loads at first and with each "Show more". */
export const COLUMN_LIMIT = 50;

/** Cursor of the next page per column; a status without one has nothing more to load. */
export type ColumnNexts = Partial<Record<TaskStatus, string>>;

/** The columns to read: the status filter when set, else every board column and the Cancelled strip. */
export const columnStatuses = (f: Pick<TaskFilters, "statuses">): TaskStatus[] => (f.statuses.length ? f.statuses : [...BOARD_COLUMNS, "cancelled"]);

/**
 * Fresh first pages (one per status, in order) merged into the rows on screen: each column's first page is replaced, the rows
 * "Show more" added past it stay (with their cursor), and a row now on a first page is not repeated.
 */
export function mergeColumns(prev: readonly TaskListItem[], prevNexts: ColumnNexts, pages: readonly { status: TaskStatus; page: TaskPage }[]): { items: TaskListItem[]; nexts: ColumnNexts } {
  const fresh = new Set(pages.flatMap((p) => p.page.items.map((t) => t.id)));
  const items: TaskListItem[] = [];
  const nexts: ColumnNexts = {};
  for (const { status, page } of pages) {
    const mine = prev.filter((t) => t.status === status);
    const more = mine.length > COLUMN_LIMIT;
    const next = more ? prevNexts[status] : page.next;
    items.push(...mergeFirstPage(mine, page.items, COLUMN_LIMIT).filter((t) => !fresh.has(t.id) || page.items.some((x) => x.id === t.id)));
    if (next) nexts[status] = next;
  }
  return { items, nexts };
}

/** A column's next page added to the rows on screen; the cursor moves on (or goes at the end). */
export function appendColumn(prev: readonly TaskListItem[], prevNexts: ColumnNexts, status: TaskStatus, page: TaskPage): { items: TaskListItem[]; nexts: ColumnNexts } {
  const have = new Set(prev.map((t) => t.id));
  const nexts = { ...prevNexts };
  if (page.next) nexts[status] = page.next;
  else delete nexts[status];
  return { items: [...prev, ...page.items.filter((t) => !have.has(t.id))], nexts };
}
