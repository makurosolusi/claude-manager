import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { isOverdue, parseDue } from "../src/dates.ts";
import { addTodo, filterTodos, markDone, removeTodo } from "../src/todo.ts";

const NOW = new Date("2026-05-10T12:00:00Z");
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todo-unit-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function cli(...argv: string[]): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const env = { TODO_FILE: join(dir, "todo.json"), TODO_NOW: NOW.toISOString() };
  const code = main(argv, { out: (l) => out.push(l), err: (l) => err.push(l) }, env);
  return { code, out, err };
}

test("addTodo lowercases tags and keeps order", () => {
  const todos = addTodo(addTodo([], 1, { text: "a" }, NOW), 2, { text: "b", tags: ["Home"] }, NOW);
  expect(todos.map((t) => t.id)).toEqual([1, 2]);
  expect(todos[1]!.tags).toEqual(["home"]);
});

test("markDone and removeTodo return null for a missing id", () => {
  const todos = addTodo([], 1, { text: "a" }, NOW);
  expect(markDone(todos, 7)).toBeNull();
  expect(removeTodo(todos, 7)).toBeNull();
  expect(markDone(todos, 1)![0]!.done).toBe(true);
});

test("filterTodos hides done unless all", () => {
  const todos = markDone(addTodo([], 1, { text: "a" }, NOW), 1)!;
  expect(filterTodos(todos, {})).toHaveLength(0);
  expect(filterTodos(todos, { all: true })).toHaveLength(1);
});

test("parseDue accepts real dates only", () => {
  expect(parseDue("2026-02-30")).toBeNull();
  expect(parseDue("2026-02-28")).toBe("2026-02-28");
});

test("isOverdue ignores done todos", () => {
  const todo = addTodo([], 1, { text: "a", due: "2026-05-01" }, NOW)[0]!;
  expect(isOverdue(todo, NOW)).toBe(true);
  expect(isOverdue({ ...todo, done: true }, NOW)).toBe(false);
});

test("cli add then list", () => {
  expect(cli("add", "buy", "milk", "--tag", "Home").out).toEqual(["added 1"]);
  expect(cli("list").out[0]).toBe("[ ] 1 buy milk #home");
});

test("cli done on a missing id exits 1", () => {
  const r = cli("done", "9");
  expect(r.code).toBe(1);
  expect(r.err[0]).toContain("no such todo");
});

test("cli rejects an unknown flag with exit 2", () => {
  expect(cli("list", "--nope").code).toBe(2);
});
