import { DEFAULT_PAGE_SIZE } from "./config.ts";
import type { Todo } from "./todo.ts";

/** Search shows twice as many rows per page as list: hits are usually short. */
export const SEARCH_PAGE_SIZE = DEFAULT_PAGE_SIZE * 2;

/** Todos whose text contains the query, case-insensitively; done ones included. */
export function searchTodos(todos: Todo[], query: string): Todo[] {
  const q = query.toLowerCase();
  return todos.filter((t) => t.text.toLowerCase().includes(q));
}
