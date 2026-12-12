/** Domain model and the pure operations on a todo list. */
export interface Todo {
  id: number;
  text: string;
  done: boolean;
  tags: string[];
  due?: string;
  createdAt: string;
}

export interface NewTodo {
  text: string;
  tags?: string[];
  due?: string;
}

export interface Filter {
  all?: boolean;
  tag?: string;
}

/** Appends a todo; tags are stored lowercase. */
export function addTodo(todos: Todo[], nextId: number, input: NewTodo, now: Date): Todo[] {
  const todo: Todo = {
    id: nextId,
    text: input.text,
    done: false,
    tags: (input.tags ?? []).map((t) => t.toLowerCase()),
    createdAt: now.toISOString(),
  };
  if (input.due) todo.due = input.due;
  return [...todos, todo];
}

/** Marks a todo done; null when the id does not exist. */
export function markDone(todos: Todo[], id: number): Todo[] | null {
  if (!todos.some((t) => t.id === id)) return null;
  return todos.map((t) => (t.id === id ? { ...t, done: true } : t));
}

/** Removes a todo; null when the id does not exist. */
export function removeTodo(todos: Todo[], id: number): Todo[] | null {
  if (!todos.some((t) => t.id === id)) return null;
  return todos.filter((t) => t.id !== id);
}

/** Open todos only, unless `all`; optionally restricted to one tag. */
export function filterTodos(todos: Todo[], f: Filter): Todo[] {
  return todos.filter((t) => (f.all || !t.done) && (!f.tag || t.tags.includes(f.tag)));
}
