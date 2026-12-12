import { expect, test } from "bun:test";
import { formatTodo, truncate } from "../src/format.ts";
import type { Todo } from "../src/todo.ts";

const NOW = new Date("2026-05-10T12:00:00Z");
const base: Todo = { id: 1, text: "buy milk", done: false, tags: ["home"], createdAt: "2026-05-01T00:00:00.000Z" };

test("formatTodo shows id, text and tags", () => {
  expect(formatTodo(base, NOW)).toBe("[ ] 1 buy milk #home");
});

test("formatTodo flags an open overdue todo", () => {
  expect(formatTodo({ ...base, due: "2026-05-01" }, NOW)).toContain("OVERDUE");
});

test("truncate shortens long text", () => {
  expect(truncate("x".repeat(80)).length).toBe(60);
});
