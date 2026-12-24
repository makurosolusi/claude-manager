import { expect, test } from "bun:test";
import { DEFAULT_FILTERS, fmtMin, filtersOf, mergeFirstPage, mergeNotDetected, minVsEst, paramsOf, queryOf, readFilters, remoteHref, remoteRows, tabColumns, type RemoteSource } from "../src/web/lib/tasks.view.ts";
import type { TaskFilters } from "../src/web/lib/tasks.view.ts";
import { placeHref } from "../src/web/lib/tasks.route.ts";
import { emptyActions } from "../src/web/components/tasks.view.tsx";
import { REVIEW_STALE_MS } from "../src/tasks/tasks.types.ts";
import type { TaskDigest } from "../src/tasks/tasks.types.ts";

const p = (s: string) => new URLSearchParams(s);

test("filters round-trip through the URL and defaults stay out of it", () => {
  expect(filtersOf(p("view=tasks"))).toEqual(DEFAULT_FILTERS);
  expect(paramsOf(DEFAULT_FILTERS)).toEqual({ view: "tasks" });
  const f = filtersOf(p("view=tasks&tab=docs&mode=list&scope=all&machines=all&manager=m1&agent=ann&status=review,bogus,blocked&q=fix"));
  expect(f).toEqual({ tab: "docs", mode: "list", thisProject: false, allMachines: true, manager: "m1", agent: "ann", statuses: ["review", "blocked"], q: "fix" });
  expect(filtersOf(new URLSearchParams(paramsOf(f, "T-4")))).toEqual(f);
  expect(paramsOf(f, "T-4").task).toBe("T-4");
});

test("the API query carries the project only for 'this project' and joins statuses", () => {
  const f = filtersOf(p("status=todo,review&q=%20x%20"));
  expect(queryOf(f, "/p", 50)).toMatchObject({ project: "/p", status: "todo,review", q: "x", limit: 50 });
  expect(queryOf({ ...f, thisProject: false }, "/p", 50).project).toBeUndefined();
});

test("a Review task older than 24 h shows 'merge not detected', other states never", () => {
  const now = 10 * REVIEW_STALE_MS;
  expect(mergeNotDetected({ status: "review", updatedAt: now - REVIEW_STALE_MS - 1 }, now)).toBe(true);
  expect(mergeNotDetected({ status: "review", updatedAt: now - REVIEW_STALE_MS }, now)).toBe(false);
  expect(mergeNotDetected({ status: "in_progress", updatedAt: 0 }, now)).toBe(false);
});

test("minutes read as 45m, 2h 5m, and against an estimate", () => {
  expect([fmtMin(null), fmtMin(45), fmtMin(125), fmtMin(120)]).toEqual(["—", "45m", "2h 5m", "2h"]);
  expect(minVsEst(12, 30)).toBe("12m of 30m");
  expect(minVsEst(12, null)).toBe("12m");
});

const open = (id: number, over: Partial<TaskDigest["open"][number]> = {}): TaskDigest["open"][number] =>
  ({ id, title: `task ${id}`, status: "todo", priority: 2, project: "/x", managerId: null, assigneeName: null, why: null, updatedAt: id, ...over });
const digest = (...o: TaskDigest["open"]): TaskDigest => ({ at: 0, counts: { backlog: 0, todo: 0, in_progress: 0, review: 0, done: 0, blocked: 0, cancelled: 0 }, open: o });
const src = (name: string, d: TaskDigest | null | undefined, over: Partial<RemoteSource> = {}): RemoteSource => ({ name, alias: "", label: name, port: 5858, tunnelOn: true, digest: d, ...over });

test("remote rows are tagged with their machine, filtered, newest first and link through the tunnel", () => {
  const rows = remoteRows([src("office", digest(open(1), open(2, { status: "blocked", title: "Fix login" }))), src("old", undefined), src("home", digest(open(3, { assigneeName: "ann" })), { alias: "Home" })], { ...DEFAULT_FILTERS, allMachines: true });
  expect(rows.map((r) => [r.machine, r.task.id])).toEqual([["Home", 3], ["office", 2], ["office", 1]]);
  expect(rows[1]!.href).toBe("http://office.localhost:5858/#/workspace?view=tasks&task=2");
  expect(remoteRows([src("office", digest(open(1), open(2, { status: "blocked" })))], { ...DEFAULT_FILTERS, statuses: ["blocked"] }).map((r) => r.task.id)).toEqual([2]);
  expect(remoteRows([src("office", digest(open(1, { title: "Fix login" }), open(2)))], { ...DEFAULT_FILTERS, q: "login" }).map((r) => r.task.id)).toEqual([1]);
  expect(remoteRows([src("h", digest(open(3, { assigneeName: "ann" }), open(4)))], { ...DEFAULT_FILTERS, agent: "ann" }).map((r) => r.task.id)).toEqual([3]);
});

test("a remote row has no link without a live named tunnel", () => {
  expect(remoteHref(null, 5858, true, 1)).toBeNull();
  expect(remoteHref("office", 5858, false, 1)).toBeNull();
});

const row = (id: number) => ({ id, title: `t${id}` }) as unknown as import("../src/tasks/tasks.types.ts").TaskListItem;
test("a poll refreshes page 1 only: rows Load more added stay, a row that moved onto page 1 is not repeated", () => {
  const shown = [1, 2, 3, 4, 5].map(row); // page 1 = 1-2 (limit 2), Load more added 3-5
  expect(mergeFirstPage(shown, [9, 3].map(row), 2).map((t) => t.id)).toEqual([9, 3, 4, 5]);
  expect(mergeFirstPage([1, 2].map(row), [7, 1].map(row), 2).map((t) => t.id)).toEqual([7, 1]);
});

test("tabs: an unknown tab falls back to All, Active reads open statuses only, Docs shows only doc cards", () => {
  expect(filtersOf(p("tab=bogus")).tab).toBe("all");
  expect(paramsOf({ ...DEFAULT_FILTERS, tab: "needs" }).tab).toBe("needs");
  expect(readFilters({ ...DEFAULT_FILTERS, tab: "active" }).statuses).toEqual(["todo", "in_progress", "review", "blocked"]);
  expect(readFilters({ ...DEFAULT_FILTERS, tab: "active", statuses: ["done"] }).statuses).toEqual(["done"]);
  expect(readFilters(DEFAULT_FILTERS).statuses).toEqual([]);
  expect(tabColumns("active")).not.toContain("backlog");
  // The server filters documents: Docs asks for only them, every other tab for none.
  expect(queryOf({ ...DEFAULT_FILTERS, tab: "docs" }, "/p", 50).docs).toBe("only");
  for (const tab of ["needs", "active", "all"] as const) expect(queryOf({ ...DEFAULT_FILTERS, tab }, "/p", 50).docs).toBe("hide");
});

test("an empty filtered list offers Clear filters, then New task; unfiltered only New task", () => {
  const seen: TaskFilters[] = [];
  const onNew = () => {};
  const f = { ...DEFAULT_FILTERS, tab: "all" as const, q: "x", statuses: ["review" as const], manager: "m1", agent: "ann" };
  const a = emptyActions(f, (n) => seen.push(n), onNew);
  expect([a.action?.label, a.secondary?.label]).toEqual(["Clear filters", "New task"]);
  a.action!.onClick!();
  expect(seen).toEqual([{ ...f, q: "", statuses: [], manager: "", agent: "" }]);
  expect(emptyActions(DEFAULT_FILTERS, () => {}, onNew)).toEqual({ action: { label: "New task", onClick: onNew } });
  expect(emptyActions(DEFAULT_FILTERS, () => {})).toEqual({ action: undefined });
  expect(emptyActions(f, () => {}).secondary).toBeUndefined();
});

test("the timeline is kept in the address on the tab All only", () => {
  const f = filtersOf(p("view=tasks&mode=timeline"));
  expect(f.mode).toBe("timeline");
  expect(filtersOf(new URLSearchParams(paramsOf(f)))).toEqual(f);
  expect(filtersOf(p("tab=needs&mode=timeline")).mode).toBe("board");
  expect(filtersOf(p("mode=gantt")).mode).toBe("board");
  expect(paramsOf({ ...f, tab: "docs" }).mode).toBeUndefined();
});

test("the tab survives a panel/full switch (it is one of the view's own URL params)", () => {
  const href = placeHref(p("tasks=1&tab=docs&mode=list"), "full");
  expect(href).toContain("tab=docs");
  expect(href).toContain("mode=list");
});
