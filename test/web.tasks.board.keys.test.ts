import { expect, test } from "bun:test";
import { boardColumns, boardKey, columnOrder, dropAction } from "../src/web/lib/tasks.board.keys.ts";
import { BOARD_COLUMNS } from "../src/web/lib/tasks.view.ts";
import type { TaskPriority, TaskStatus } from "../src/tasks/tasks.types.ts";

type C = { id: number; status: TaskStatus; priority: TaskPriority; createdAt: number; doneAt: number | null; updatedAt: number };
const c = (id: number, status: TaskStatus, priority: TaskPriority = 2, createdAt = id, over: Partial<C> = {}): C => ({ id, status, priority, createdAt, doneAt: null, updatedAt: 1000 - id, ...over });
const ids = (cols: C[][]) => cols.map((col) => col.map((t) => t.id));

test("a column is ordered by priority, then created order; done by newest done", () => {
  expect(columnOrder([c(1, "todo"), c(2, "todo", 0), c(3, "todo", 2, 0), c(4, "todo", 1)]).map((t) => t.id)).toEqual([2, 4, 3, 1]);
  expect(columnOrder([c(1, "done", 0, 1, { doneAt: 5 }), c(2, "done", 3, 2, { doneAt: 9 })]).map((t) => t.id)).toEqual([2, 1]);
});

test("a poll that reorders the page by activity leaves every column in the same order", () => {
  const first = [c(1, "todo"), c(2, "todo"), c(3, "in_progress"), c(4, "todo", 1), c(5, "in_progress")];
  // The next poll: newest-updated first (the API's order) and new updatedAt values; nothing that orders a column changed.
  const poll = [first[4]!, first[0]!, first[3]!, first[2]!, first[1]!].map((t, i) => ({ ...t, updatedAt: 5000 + i }));
  expect(ids(boardColumns(poll, BOARD_COLUMNS))).toEqual(ids(boardColumns(first, BOARD_COLUMNS)));
  expect(ids(boardColumns(first, BOARD_COLUMNS))).toEqual([[], [4, 1, 2], [3, 5], [], [], []]);
});

const cols = boardColumns([c(1, "backlog"), c(2, "todo", 1), c(3, "todo"), c(4, "todo", 3), c(5, "review")], BOARD_COLUMNS);
const key = (id: number, k: string, alt = false) => boardKey(cols, BOARD_COLUMNS, id, k, alt);

test("arrows move the focus: up and down in a column, left and right to the nearest column with cards", () => {
  expect(key(2, "ArrowDown")).toEqual({ kind: "focus", id: 3 });
  expect(key(3, "ArrowUp")).toEqual({ kind: "focus", id: 2 });
  expect(key(2, "ArrowUp")).toBeNull();
  expect(key(2, "End")).toEqual({ kind: "focus", id: 4 });
  expect(key(4, "Home")).toEqual({ kind: "focus", id: 2 });
  expect(key(4, "ArrowRight")).toEqual({ kind: "focus", id: 5 }); // skips the empty In progress, keeps the row as far as it goes
  expect(key(3, "ArrowLeft")).toEqual({ kind: "focus", id: 1 });
  expect(key(1, "ArrowLeft")).toBeNull();
  expect(key(2, "Enter")).toBeNull();
});

test("Alt+←/→ moves the status one column; Alt+↑/↓ changes the priority within 0..3", () => {
  expect(key(3, "ArrowRight", true)).toEqual({ kind: "status", id: 3, to: "in_progress" });
  expect(key(3, "ArrowLeft", true)).toEqual({ kind: "status", id: 3, to: "backlog" });
  expect(key(1, "ArrowLeft", true)).toBeNull();
  expect(key(3, "ArrowUp", true)).toEqual({ kind: "priority", id: 3, to: 1 });
  expect(key(3, "ArrowDown", true)).toEqual({ kind: "priority", id: 3, to: 3 });
  expect(key(4, "ArrowDown", true)).toBeNull();
  const done = boardColumns([c(9, "done")], BOARD_COLUMNS);
  expect(boardKey(done, BOARD_COLUMNS, 9, "ArrowRight", true)).toBeNull();
});

test("a drop in another column moves the status; within the column it takes the priority of where it lands", () => {
  expect(dropAction(cols, BOARD_COLUMNS, 3, BOARD_COLUMNS.indexOf("review"), 5)).toEqual({ kind: "status", id: 3, to: "review" });
  expect(dropAction(cols, BOARD_COLUMNS, 4, 1, 2)).toEqual({ kind: "priority", id: 4, to: 1 });
  expect(dropAction(cols, BOARD_COLUMNS, 2, 1, null)).toEqual({ kind: "priority", id: 2, to: 3 });
  expect(dropAction(cols, BOARD_COLUMNS, 3, 1, 3)).toBeNull();
  expect(dropAction(cols, BOARD_COLUMNS, 99, 0, null)).toEqual({ kind: "status", id: 99, to: "backlog" });
});
