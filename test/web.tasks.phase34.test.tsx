import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnalyticsSummaryLine } from "../src/web/components/tasks.analytics.tsx";
import { LastActivity } from "../src/web/components/tasks.activity.tsx";
import { AttentionStrip } from "../src/web/components/tasks.attention.tsx";
import { TasksBoard } from "../src/web/components/tasks.board.tsx";
import { mostBounced } from "../src/web/lib/tasks.analytics.ts";
import { activityOf } from "../src/web/lib/tasks.activity.ts";
import { doneGroups, reviewKey } from "../src/web/lib/tasks.board.keys.ts";
import { attention } from "../src/web/lib/tasks.signals.ts";
import type { TaskAnalytics, TaskCost, TaskListItem } from "../src/tasks/tasks.types.ts";

const DAY = 86_400_000;
const NOW = new Date(2026, 5, 17, 15, 0, 0).getTime(); // a Wednesday afternoon, local time
const midnight = new Date(2026, 5, 17).getTime();

test("a/b act only outside inputs and without a modifier", () => {
  const ok = { tag: "LI", editable: false, mod: false };
  expect(reviewKey("a", ok)).toBe("accept");
  expect(reviewKey("b", ok)).toBe("back");
  expect(reviewKey("c", ok)).toBeNull();
  expect(reviewKey("a", { ...ok, tag: "TEXTAREA" })).toBeNull();
  expect(reviewKey("b", { ...ok, tag: "INPUT" })).toBeNull();
  expect(reviewKey("a", { ...ok, editable: true })).toBeNull();
  expect(reviewKey("a", { ...ok, mod: true })).toBeNull();
});

test("a review item of For the team is focusable and advertises a/b; other items are not", () => {
  const t = (id: number, over: Partial<TaskListItem>): TaskListItem => ({
    id, title: `Task ${id}`, status: "todo", priority: 2, kind: null, doc: null, managerId: "m1", project: "/p", cwd: "/p", runs: 0, subtasks: 0, subtasksDone: 0,
    createdAt: 0, updatedAt: NOW, startedAt: null, estMin: null, lastRun: null, ...over,
  } as unknown as TaskListItem);
  const signals = attention([t(1, { status: "review" }), t(2, { managerId: null })], [], NOW);
  const html = (readOnly: boolean) => renderToStaticMarkup(createElement(AttentionStrip, { signals, now: NOW, readOnly, href: (id: number) => `#/t/${id}`, open: [], onChanged: () => {} }));
  const rw = html(false);
  expect(rw.match(/aria-keyshortcuts="a b"/g)).toHaveLength(1);
  expect(rw.match(/tabindex="0"/g)).toHaveLength(1);
  expect(html(true)).not.toContain("aria-keyshortcuts");
});

test("Done groups: today, the last 7 days, older; empty groups are left out", () => {
  const card = (id: number, doneAt: number | null) => ({ id, doneAt });
  const g = doneGroups([card(1, midnight + 1000), card(2, midnight - 1), card(3, midnight - 6 * DAY), card(4, midnight - 7 * DAY), card(5, null)], NOW);
  expect(g.map((x) => [x.label, x.cards.map((c) => c.id)])).toEqual([["Today", [1]], ["This week", [2, 3]], ["Older", [4, 5]]]);
  expect(doneGroups([card(1, midnight)], NOW).map((x) => x.label)).toEqual(["Today"]);
  expect(doneGroups([], NOW)).toEqual([]);
});

test("the Done column shows its group headings; other columns do not", () => {
  const card = (id: number, status: TaskListItem["status"], doneAt: number | null) => ({
    id, title: `Task ${id}`, status, priority: 2, kind: null, doc: null, managerId: "m1", project: "/p", cwd: "/p", runs: 0, subtasks: 0, subtasksDone: 0,
    createdAt: id, updatedAt: NOW, doneAt, startedAt: null, estMin: null, lastRun: null,
  }) as unknown as TaskListItem;
  const html = renderToStaticMarkup(createElement(TasksBoard, { now: NOW, href: (id: number) => `#/t/${id}`, items: [card(1, "done", NOW - 1000), card(2, "done", NOW - 30 * DAY), card(3, "todo", null)] }));
  expect(html).toContain(">Today<");
  expect(html).toContain(">Older<");
  expect(html).not.toContain(">This week<");
  // A long time beside the number is cut; the number itself never wraps.
  expect(html).toContain('class="shrink-0 font-mono whitespace-nowrap">T-3<');
  expect(html).toContain('class="ml-auto min-w-0 truncate"><time');
});

const cost = (id: number, bounces: number): TaskCost => ({ id, title: `T${id}`, status: "done", estMin: null, runs: 1, workMin: 10, wallMin: 10, tokens: 100, bounces });
const role = { role: "coder", model: "opus", runs: 2, verified: 1, failed: 1, bounced: 0, successPct: 50, avgTokens: 1, avgMin: 1 };

test("analytics numbers become links: the list view, the most sent back task, and the runs by role", () => {
  const a: TaskAnalytics = { since: 0, roles: [role], tasks: [cost(1, 1), cost(2, 3), cost(3, 0)] };
  expect(mostBounced(a)).toEqual({ id: 2, bounces: 3 });
  expect(mostBounced({ tasks: [cost(1, 0)] })).toBeNull();
  const html = renderToStaticMarkup(createElement(AnalyticsSummaryLine, { a, onDetails: () => {}, links: { list: "#/list", task: (id: number) => `#/task/${id}` } }));
  expect(html).toContain('href="#/list"');
  expect(html).toContain('href="#/task/2"');
  expect(html).toContain("Not right yet: 4");
  expect(html).toMatch(/<button[^>]*>1 of 2 runs passed<\/button>/);
  const plain = renderToStaticMarkup(createElement(AnalyticsSummaryLine, { a, onDetails: () => {} }));
  expect(plain).not.toContain("href=");
});

test("last activity: the first running row of the board, Idle when nothing runs, long lines cut", () => {
  const row = (who: string, last: string, stalled = false) => ({ kind: "worker" as const, who, task: "t", last, stalled });
  expect(activityOf("m1", "Shop", { now: [row("coder", "edited a.ts", true), row("tester", "ran tests")] })).toEqual({ id: "m1", label: "Shop", line: "tester: ran tests", stalled: false });
  expect(activityOf("m1", "Shop", { now: [] }).line).toBe("Idle");
  expect(activityOf("m1", "Shop", { now: [row("w", "x".repeat(200))] }).line.length).toBeLessThanOrEqual(90);
  const html = renderToStaticMarkup(createElement(LastActivity, { rows: [activityOf("m1", "Shop", { now: [row("coder", "edited a.ts")] })] }));
  expect(html).toContain("Last activity");
  expect(html).toContain("coder: edited a.ts");
  expect(renderToStaticMarkup(createElement(LastActivity, { rows: [] }))).toBe("");
});
