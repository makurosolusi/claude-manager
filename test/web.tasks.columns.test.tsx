import { expect, onTestFinished, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import * as client from "../src/web/lib/tasks.client.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TasksBoard } from "../src/web/components/tasks.board.tsx";
import { TASK_DRAG_TYPE } from "../src/web/components/tasks.board.card.tsx";
import { appendColumn, COLUMN_LIMIT, columnStatuses, mergeColumns } from "../src/web/lib/tasks.columns.ts";
import { DEFAULT_FILTERS, queryOf } from "../src/web/lib/tasks.view.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { listTasks, upsertTask } from "../src/tasks/tasks.store.ts";
import { emptyCounts, type TaskListItem, type TaskPage, type TaskStatus } from "../src/tasks/tasks.types.ts";

const item = (id: number, status: TaskStatus): TaskListItem => ({
  id, parentId: null, project: "/p", cwd: "/p", managerId: "m1", scope: "m1:0", title: `Task ${id}`, body: "", status, why: null, priority: 2, source: "manager", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: 1, startedAt: null, doneAt: null,
  runs: 0, tokens: null, subtasks: 0, subtasksDone: 0,
});

/** The host's answer for one status filter, as the board asks it: `limit` newest first, with the status-blind counts. */
function ask(db: ReturnType<typeof openTasksDb>, status: TaskStatus, cursor?: string): TaskPage {
  const q = queryOf({ ...DEFAULT_FILTERS, statuses: [status] }, undefined, COLUMN_LIMIT, cursor);
  return listTasks(db, { status: [status], limit: q.limit as number, ...(cursor ? { cursor } : {}) });
}

test("a board with more than 200 busy Review and Done tasks still gets its Backlog cards, and the counts match the cards", () => {
  const dir = mkdtempSync(join(tmpdir(), "tasks-columns-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const db = openTasksDb(join(dir, "tasks.db"));
  const add = (status: TaskStatus, n: number, at: number) => { for (let i = 0; i < n; i++) upsertTask(db, { project: "/p", cwd: "/p", title: `${status} ${i}`, source: "owner", status }, "test", at + i); };
  add("backlog", 28, 1_000); // old
  add("todo", 1, 1_000);
  add("review", 120, 100_000); // newer than the backlog: a 200-row page of everything would hold only these
  add("done", 120, 200_000);
  expect(listTasks(db, { limit: 200 }).items.some((t) => t.status === "backlog")).toBe(false); // the old single page

  const statuses = columnStatuses(DEFAULT_FILTERS);
  let state = mergeColumns([], {}, statuses.map((status) => ({ status, page: ask(db, status) })));
  const counts = ask(db, "backlog").counts;
  const inColumn = (s: TaskStatus) => state.items.filter((t) => t.status === s).length;
  expect(inColumn("backlog")).toBe(COLUMN_LIMIT > 28 ? 28 : COLUMN_LIMIT);
  expect(inColumn("backlog")).toBe(counts.backlog);
  expect(inColumn("todo")).toBe(counts.todo);
  expect(inColumn("review")).toBe(COLUMN_LIMIT);
  expect(state.nexts.review).toBeTruthy();
  expect(state.nexts.backlog).toBeUndefined();

  const html = renderToStaticMarkup(createElement(TasksBoard, { now: 1_000_000, href: (id) => `#${id}`, items: state.items, counts, nexts: state.nexts }));
  expect(html).toContain("backlog 0");
  expect(html).toContain('aria-label="28 tasks"');
  expect(html.match(/Nothing here\./g)).toHaveLength(2); // only In progress and Blocked, which are empty
  expect(html).toContain("Show more (70 left)");

  // Show more: the next page of Review adds cards, drops no one, and the cursor ends at the last page.
  state = appendColumn(state.items, state.nexts, "review", ask(db, "review", state.nexts.review));
  expect(inColumn("review")).toBe(COLUMN_LIMIT * 2);
  state = appendColumn(state.items, state.nexts, "review", ask(db, "review", state.nexts.review));
  expect(inColumn("review")).toBe(counts.review);
  expect(state.nexts.review).toBeUndefined();
  expect(new Set(state.items.map((t) => t.id)).size).toBe(state.items.length);
});

test("an empty Backlog is a strip that takes a drop; with a card it is a column again", async () => {
  const moved = spyOn(client, "setStatus").mockImplementation(async () => ({ task: {} as never }));
  const restore = installTinyDom();
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(createElement(TasksBoard, { now: 1, href: (id) => `#${id}`, readOnly: false, items: [item(1, "todo")] })));
    const find = (n: Node): Node | undefined => ((n as Element).getAttribute?.("aria-label") === "Backlog" && n.nodeName === "SECTION" ? n : [...n.childNodes].map(find).find(Boolean));
    const backlog = find(box)!;
    const props = (backlog as unknown as Record<string, { onDrop: (e: unknown) => void }>)[Object.keys(backlog).find((k) => k.startsWith("__reactProps"))!]!;
    flushSync(() => props.onDrop({ preventDefault() {}, target: { closest: () => null }, dataTransfer: { getData: (type: string) => (type === TASK_DRAG_TYPE ? "1" : "") } }));
    expect(moved.mock.calls).toEqual([[1, "backlog", "todo"]]);
  } finally {
    root.unmount();
    await Bun.sleep(20);
    restore();
    moved.mockRestore();
  }
  const html = (items: TaskListItem[]) => renderToStaticMarkup(createElement(TasksBoard, { now: 1, href: (id) => `#${id}`, items }));
  expect(html([item(1, "todo")])).toContain("grid-template-columns:2.75rem minmax(12.5rem,1fr)");
  // Each column shows its status picture, the narrow Backlog strip too.
  expect(html([item(1, "todo")])).toContain("lucide-inbox");
  expect(html([item(1, "todo")])).toContain("lucide-list-todo");
  expect(html([item(1, "backlog")])).not.toContain("grid-template-columns");
});

test("a poll keeps the rows Show more added and does not repeat a card that moved to another column", () => {
  const page = (items: TaskListItem[], next: string | null): TaskPage => ({ items, next, counts: emptyCounts() });
  const first = Array.from({ length: COLUMN_LIMIT }, (_, i) => item(i + 1, "review"));
  const extra = item(900, "review");
  const prev = [...first, extra, item(700, "todo")];
  const out = mergeColumns(prev, { review: "9:900" }, [
    { status: "todo", page: page([item(1, "todo")], null) }, // T-1 moved from Review to To do
    { status: "review", page: page(first.slice(1), "9:50") },
  ]);
  expect(out.items.filter((t) => t.id === 1)).toHaveLength(1);
  expect(out.items.find((t) => t.id === 1)?.status).toBe("todo");
  expect(out.items.some((t) => t.id === 900)).toBe(true);
  expect(out.nexts.review).toBe("9:900");
});
