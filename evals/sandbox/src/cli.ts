import { intFlag, parseArgs, type Parsed } from "./args.ts";
import { DEFAULT_PAGE_SIZE, now, storePath, type Env } from "./config.ts";
import { isOverdue, parseDue } from "./dates.ts";
import { formatPage } from "./format.ts";
import { paginate } from "./paginate.ts";
import { SEARCH_PAGE_SIZE, searchTodos } from "./search.ts";
import { load, save } from "./store.ts";
import { addTodo, filterTodos, markDone, removeTodo } from "./todo.ts";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = "usage: todo <add|list|search|done|rm|stats> [args] [--flags]; see README.md";
const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

type Handler = (p: Parsed, io: Io, env: Env) => number;

const add: Handler = (p, io, env) => {
  const text = p.positional.join(" ").trim();
  if (!text) throw new Error("add needs a text");
  const due = typeof p.flags.due === "string" ? parseDue(p.flags.due) : undefined;
  if (due === null) throw new Error("--due must be a real YYYY-MM-DD date");
  const tags = typeof p.flags.tag === "string" ? p.flags.tag.split(",").filter(Boolean) : [];
  const path = storePath(env);
  const store = load(path);
  const todos = addTodo(store.todos, store.nextId, { text, tags, due }, now(env));
  save(path, { nextId: store.nextId + 1, todos });
  io.out(`added ${store.nextId}`);
  return EXIT_OK;
};

const list: Handler = (p, io, env) => {
  const tag = typeof p.flags.tag === "string" ? p.flags.tag.toLowerCase() : undefined;
  const todos = filterTodos(load(storePath(env)).todos, { all: p.flags.all === true, tag });
  const page = paginate(todos, intFlag(p.flags, "page", 1), intFlag(p.flags, "size", DEFAULT_PAGE_SIZE));
  for (const line of formatPage(page, now(env))) io.out(line);
  return EXIT_OK;
};

const search: Handler = (p, io, env) => {
  const query = p.positional.join(" ").trim();
  if (!query) throw new Error("search needs a query");
  const hits = searchTodos(load(storePath(env)).todos, query);
  const page = paginate(hits, intFlag(p.flags, "page", 1), intFlag(p.flags, "size", SEARCH_PAGE_SIZE));
  for (const line of formatPage(page, now(env))) io.out(line);
  return EXIT_OK;
};

/** done and rm share the id lookup and the missing-id error. */
function byId(apply: typeof markDone, verb: string): Handler {
  return (p, io, env) => {
    const id = Number(p.positional[0]);
    if (!Number.isInteger(id)) throw new Error(`${verb} needs a numeric id`);
    const path = storePath(env);
    const store = load(path);
    const todos = apply(store.todos, id);
    if (!todos) {
      io.err(`no such todo: ${id}`);
      return EXIT_FAIL;
    }
    save(path, { ...store, todos });
    io.out(`${verb} ${id}`);
    return EXIT_OK;
  };
}

const stats: Handler = (_p, io, env) => {
  const { todos } = load(storePath(env));
  const at = now(env);
  io.out(`open: ${todos.filter((t) => !t.done).length}`);
  io.out(`done: ${todos.filter((t) => t.done).length}`);
  io.out(`overdue: ${todos.filter((t) => isOverdue(t, at)).length}`);
  return EXIT_OK;
};

const COMMANDS: Record<string, Handler> = {
  add,
  list,
  search,
  done: byId(markDone, "done"),
  rm: byId(removeTodo, "removed"),
  stats,
};

/** Runs one CLI invocation and returns the exit code. */
export function main(argv: string[], io: Io, env: Env): number {
  try {
    const parsed = parseArgs(argv);
    const handler = COMMANDS[parsed.command];
    if (!handler || parsed.flags.help) {
      io.out(USAGE);
      return handler ? EXIT_OK : EXIT_USAGE;
    }
    return handler(parsed, io, env);
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    return EXIT_USAGE;
  }
}

if (import.meta.main) {
  const io: Io = { out: (l) => process.stdout.write(l + "\n"), err: (l) => process.stderr.write(l + "\n") };
  process.exit(main(process.argv.slice(2), io, process.env));
}
