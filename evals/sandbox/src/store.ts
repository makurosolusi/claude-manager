import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Todo } from "./todo.ts";

export interface Store {
  nextId: number;
  todos: Todo[];
}

const EPOCH = "1970-01-01T00:00:00.000Z";

/** Fills the fields that files written by v0.1 do not have. */
function normalize(raw: Partial<Todo> & { id: number; text: string }): Todo {
  const todo: Todo = {
    id: raw.id,
    text: raw.text,
    done: raw.done ?? false,
    tags: raw.tags ?? [],
    createdAt: raw.createdAt ?? EPOCH,
  };
  if (raw.due) todo.due = raw.due;
  return todo;
}

/** Reads the store; a missing file is an empty store. */
export function load(path: string): Store {
  if (!existsSync(path)) return { nextId: 1, todos: [] };
  const data = JSON.parse(readFileSync(path, "utf8")) as { nextId?: number; todos?: Array<Partial<Todo> & { id: number; text: string }> };
  const todos = (data.todos ?? []).map(normalize);
  const nextId = data.nextId ?? Math.max(0, ...todos.map((t) => t.id)) + 1;
  return { nextId, todos };
}

/** Writes the store as pretty JSON. */
export function save(path: string, store: Store): void {
  writeFileSync(path, JSON.stringify({ version: 1, ...store }, null, 2) + "\n");
}
