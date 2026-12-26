import { afterEach, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import * as taskDrawer from "../src/web/components/tasks.drawer.tsx";
import * as allTimeline from "../src/web/components/journey.timeline.projects.tsx";
import * as projectTimeline from "../src/web/components/journey.timeline.view.tsx";
import * as analytics from "../src/web/components/tasks.analytics.tsx";
import * as toolbar from "../src/web/components/tasks.toolbar.tsx";
import type { TimelineRow } from "../src/tasks/timeline.types.ts";
import { TasksView } from "../src/web/components/tasks.view.tsx";
import * as create from "../src/web/components/tasks.create.tsx";
import { TasksPage } from "../src/web/pages/tasks.page.tsx";
import * as client from "../src/web/lib/tasks.client.ts";
import { queryOf, type TaskFilters } from "../src/web/lib/tasks.view.ts";
import { emptyCounts, type TaskListItem } from "../src/tasks/tasks.types.ts";

// test-only fixtures
const item = (id: number, cwd: string): TaskListItem => ({
  id, parentId: null, project: cwd, cwd, managerId: null, scope: "s", title: `Task ${id}`, body: "", status: "todo", why: null, priority: 2, source: "manager", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: 0, startedAt: null, doneAt: null,
  runs: 0, tokens: null, subtasks: 0, subtasksDone: 0,
});
const items = [item(1, "/work/shop"), item(2, "C:\\work\\blog")];
const root = { id: "/work/shop", name: "shop", path_display: "/work/shop" };
const recents = { live: [], past: [], loaded: true, more: false, loadMore: () => {} };

let spy: ReturnType<typeof spyOn> | undefined;
afterEach(() => spy?.mockRestore());

function page(query: string, global: boolean, error: string | null = null) {
  let asked: Record<string, unknown> = {};
  spy = spyOn(client, "useTasks").mockImplementation((f: TaskFilters, project: string | undefined) => {
    asked = queryOf(f, project, 50);
    return { items: error ? [] : items, counts: emptyCounts(), next: null, columnNext: {}, remotes: [], loading: false, error, reload() {}, loadMore() {}, loadMoreColumn() {} };
  });
  const html = renderToStaticMarkup(createElement(TasksView, { params: new URLSearchParams(query), root: global ? undefined : root, recents, readOnly: false, global }));
  return { html, asked };
}

test("global page asks for visible tasks of all projects", () => {
  for (const query of ["", "scope=this&mode=list"]) {
    const { asked } = page(query, true);
    expect(asked.visible).toBe(1);
    expect(asked.project).toBeUndefined();
  }
});

test("row names its project, on the board and in the list", () => {
  for (const query of ["", "mode=list"]) {
    const { html } = page(query, true);
    expect(html).toContain(">shop</span>");
    expect(html).toContain(">blog</span>");
    expect(html).toContain('href="#/tasks?');
    // Task links stay on this page; only "Start a manager" leaves it, for the project's own chat.
    expect(html).not.toMatch(/#\/workspace\?[^"]*task=/);
  }
});

test("no This project switch", () => {
  const { html } = page("", true);
  expect(html).not.toContain("All projects");
  expect(html).not.toContain("This project");
});

test("New task is in the page header, and on all projects the form asks which project", () => {
  spy = spyOn(client, "useTasks").mockImplementation(() => ({ items, counts: emptyCounts(), next: null, columnNext: {}, remotes: [], loading: false, error: null, reload() {}, loadMore() {}, loadMoreColumn() {} }));
  const header = renderToStaticMarkup(createElement(TasksPage, { params: new URLSearchParams() }));
  expect(header.match(/New task/g)).toHaveLength(1);
  const form = spyOn(create, "CreateTask").mockImplementation(({ projects, cwd }) => createElement("p", null, `${projects?.map((p) => p.name).join()} in ${cwd}`));
  try {
    const html = renderToStaticMarkup(createElement(TasksView, { params: new URLSearchParams(), root: undefined, recents, readOnly: false, global: true, roots: [root] }));
    expect(html).toContain("<p>shop in /work/shop</p>");
  } finally {
    form.mockRestore();
  }
});

test("temp folders are offered only when there is no other; missing ones never", () => {
  spy = spyOn(client, "useTasks").mockImplementation(() => ({ items, counts: emptyCounts(), next: null, columnNext: {}, remotes: [], loading: false, error: null, reload() {}, loadMore() {}, loadMoreColumn() {} }));
  const form = spyOn(create, "CreateTask").mockImplementation(({ projects, reading }) => createElement("p", null, `[${projects?.map((p) => p.name).join()}] ${reading}`));
  const temp = { id: "/tmp/x", name: "scratch", path_display: "/tmp/x", kind: "temp" as const };
  const gone = { id: "/work/gone", name: "gone", path_display: "/work/gone", kind: "missing" as const };
  const offered = (roots: (typeof temp | typeof gone | typeof root)[] | undefined) => renderToStaticMarkup(createElement(TasksView, { params: new URLSearchParams(), root: undefined, recents, readOnly: false, global: true, roots }));
  try {
    expect(offered([root, temp, gone])).toContain("<p>[shop] false</p>");
    expect(offered([temp, gone])).toContain("<p>[scratch] false</p>");
    expect(offered([gone])).toContain("<p>[] false</p>");
    expect(offered(undefined)).toContain("<p>[] true</p>");
  } finally {
    form.mockRestore();
  }
});

test("New task with no project says so and leads to the Workspace, not while the folders are still read", () => {
  const form = (projects: { id: string; name: string }[], reading = false) => renderToStaticMarkup(createElement(create.CreateTask, {
    open: true, onClose() {}, cwd: projects[0]?.id ?? "", projects, reading, managers: [], defaultManager: "", parents: [], onCreated() {},
  }));
  const none = form([]);
  expect(none).toContain("A task belongs to a project. Open one first.");
  expect(none).toMatch(/<a href="#\/workspace"[^>]*>Open a project<\/a>/);
  expect(none).toContain(">Cancel</button>");
  expect(none).not.toContain("Create task");
  expect(none).not.toContain("<input");
  for (const html of [form([], true), form([{ id: "/work/shop", name: "shop" }])]) {
    expect(html).not.toContain("Open one first");
    expect(html).toContain("<input");
    expect(html).toContain("Create task");
  }
});

test("a failed read shows the error with Retry, not an empty list", () => {
  const { html } = page("", true, "host is down");
  expect(html).toContain("Could not read the tasks: host is down");
  expect(html).toContain("Retry");
  expect(html).not.toContain("No tasks here");
});

test("a project's Tasks view is unchanged", () => {
  const { html, asked } = page("view=tasks&mode=list", false);
  expect(asked.project).toBe("/work/shop");
  expect(asked.visible).toBeUndefined();
  expect(html).toContain("All projects");
  expect(html).not.toContain(">blog</span>");
  expect(html).toContain('href="#/workspace?view=tasks&amp;mode=list&amp;task=T-1"');
});

test("global page leaves hidden projects out of the unfiled requests and the analytics", () => {
  for (const global of [true, false]) {
    const inbox = spyOn(client, "useInbox").mockImplementation(() => ({ items: [], error: null, reload() {} }));
    const strip = spyOn(analytics, "AnalyticsStrip").mockImplementation(() => null);
    page("", global);
    expect(inbox.mock.calls.at(-1)![1]).toBe(global);
    expect(strip.mock.calls.at(-1)![0].visible).toBe(global);
    inbox.mockRestore();
    strip.mockRestore();
    spy?.mockRestore();
  }
});

function timelinePage(query: string, global: boolean) {
  const one = spyOn(projectTimeline, "JourneyTimeline").mockImplementation(() => createElement("i"));
  const every = spyOn(allTimeline, "JourneyProjects").mockImplementation(() => createElement("i"));
  let asked: TaskFilters | undefined;
  spy = spyOn(client, "useTasks").mockImplementation((f: TaskFilters) => {
    asked = f;
    return { items, counts: emptyCounts(), next: null, columnNext: {}, remotes: [], loading: false, error: "host is down", reload() {}, loadMore() {}, loadMoreColumn() {} };
  });
  const roots = [{ id: "r1", name: "shop", path_display: "/work/shop" }, { id: "/Users/x/Projects/demo", name: "demo", path_display: "~/Projects/demo" }];
  const html = renderToStaticMarkup(createElement(TasksView, { params: new URLSearchParams(query), root: global ? undefined : root, recents, readOnly: false, global, roots }));
  const shown = { one: one.mock.calls.at(-1)?.[0], every: every.mock.calls.at(-1)?.[0] };
  one.mockRestore();
  every.mockRestore();
  return { html, asked: asked!, ...shown };
}

/** Runs `what` with a location that only remembers where it was sent. */
function moves(what: () => void): string[] {
  const old = Object.getOwnPropertyDescriptor(globalThis, "location");
  const sent: string[] = [];
  Object.defineProperty(globalThis, "location", { configurable: true, value: { replace: (h: string) => sent.push(h), set hash(h: string) { sent.push(h); } } });
  try {
    what();
  } finally {
    if (old) Object.defineProperty(globalThis, "location", old);
    else delete (globalThis as { location?: unknown }).location;
  }
  return sent;
}

const bar = (over: Partial<TimelineRow>): TimelineRow => ({
  id: 4, title: "Task 4", state: "working", status: "in_progress", askedAt: 0, closedAt: null, pieces: [], marks: [], managerId: "m1", chatOpen: true, steps: [], moreSteps: 0, ...over,
});

test("Timeline shows the project's tasks and leaves out what does not act on it", () => {
  const { html, one, every, asked } = timelinePage("view=tasks&mode=timeline&status=todo&q=x", false);
  expect(one).toMatchObject({ kind: "tasks", project: "/work/shop", range: { scale: "day", at: null } });
  expect(every).toBeUndefined();
  expect(asked).toMatchObject({ q: "", statuses: [] });
  expect(html).toContain('aria-pressed="true" aria-label="Timeline"');
  expect(html).toContain("All projects");
  expect(html).toContain('aria-label="Search tasks"'); // the same field as on Board and List
  for (const gone of ["All managers","All agents", "Could not read", "Insights", "Task 1"]) expect(html).not.toContain(gone);
});

test("Timeline of all projects links each known project to its own", () => {
  for (const [query, global] of [["mode=timeline&scale=week", true], ["view=tasks&mode=timeline&scope=all&scale=week", false]] as const) {
    const { one, every } = timelinePage(query, global);
    expect(one).toBeUndefined();
    expect(every!.projectHref!({ root: "/work/shop", name: "shop" })).toBe("#/workspace?root=r1&view=tasks&mode=timeline&scale=week");
    expect(every!.projectHref!({ root: "/gone", name: "gone" })).toBeUndefined();
    expect(every!.projectHref!({ root: "/Users/x/Projects/demo", name: "demo" })).toContain(`root=${encodeURIComponent("/Users/x/Projects/demo")}&view=tasks`);
  }
});

test("Timeline: a pressed step opens the drawer with that step's history", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ token: "tok", items: [] })) as unknown as typeof fetch;
  const restore = installTinyDom();
  const step = bar({ id: 9, title: "A small step", state: "stuck" });
  spy = spyOn(client, "useTasks").mockImplementation(() => ({ items, counts: emptyCounts(), next: null, columnNext: {}, remotes: [], loading: false, error: null, reload() {}, loadMore() {}, loadMoreColumn() {} }));
  const inbox = spyOn(client, "useInbox").mockImplementation(() => ({ items: [], error: null, reload() {} }));
  const chart = spyOn(allTimeline, "JourneyProjects").mockImplementation(({ onOpen, onBar }) => createElement("p", null,
    createElement("button", { onClick: () => onOpen!(step, { root: "/work/shop", name: "shop" }) }, "step"),
    createElement("button", { onClick: () => onBar!({ ...step, state: "done" }) }, "read")));
  const drawer = spyOn(taskDrawer, "TaskDrawer").mockImplementation(({ life }) => createElement("aside", null, life));
  // The tiny page cannot draw the toolbar's selects, which only show off the timeline.
  const tools = spyOn(toolbar, "TasksToolbar").mockImplementation(() => createElement("div"));
  const box = tinyBox();
  const root = createRoot(box);
  const show = (query: string) => flushSync(() => root.render(createElement(TasksView, { params: new URLSearchParams(query), root: undefined, recents, readOnly: false, global: true, roots: [] })));
  try {
    show("view=tasks&mode=timeline");
    flushSync(() => press(box, "step"));
    expect(location.hash).toContain("task=T-9");
    show("view=tasks&mode=timeline&task=T-9");
    expect(box.textContent).toContain("Stuck");
    show("view=tasks&mode=timeline&task=T-4");
    expect(box.textContent).not.toContain("Stuck");
    const aside = (n: Node): Node | undefined => (n.nodeName === "ASIDE" ? n : [...n.childNodes].map(aside).find(Boolean));
    show("view=tasks&mode=timeline&task=T-9");
    flushSync(() => press(box, "read"));
    expect(aside(box)!.textContent).toContain("Done");
    expect(aside(box)!.textContent).not.toContain("Stuck");
    // Off the timeline there are no live rows to follow, so no history from an earlier look is drawn. Docs is the tab the tiny page can draw.
    show("view=tasks&tab=docs&task=T-9");
    expect(aside(box)!.textContent).toBe("");
  } finally {
    root.unmount();
    await Bun.sleep(20);
    for (const mocked of [inbox, chart, drawer, tools]) mocked.mockRestore();
    restore();
    globalThis.fetch = realFetch;
  }
});

test("Timeline: Ask only with an open chat, a row opens the drawer, and the address keeps the stretch", () => {
  const { one } = timelinePage("view=tasks&mode=timeline&at=7", false);
  expect(one!.onAskFor!(bar({ chatOpen: undefined }))).toBeUndefined();
  expect(one!.onAskFor!(bar({ managerId: null }))).toBeUndefined();
  const sent = moves(() => {
    one!.onAskFor!(bar({}))!();
    one!.onOpen!(bar({}));
    one!.onRange({ scale: "month", at: null });
  });
  expect(sent).toEqual(["#/workspace?chat=m1", "#/workspace?view=tasks&mode=timeline&task=T-4&at=7", "#/workspace?view=tasks&mode=timeline&scale=month"]);
  const beside = timelinePage("tasks=1&chat=m1&mode=timeline", false).one!;
  expect(moves(() => beside.onAskFor!(bar({}))!())).toEqual([]);
});

test("Timeline is for the tab All: another tab in the address reads as Board", () => {
  const { html, one, every } = timelinePage("view=tasks&tab=active&mode=timeline", false);
  expect(one ?? every).toBeUndefined();
  expect(html).toContain('aria-pressed="true" aria-label="Board"');
});

test("the inbox and analytics reads send visible=1 only when asked", async () => {
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return Response.json({ items: [] });
  }) as typeof fetch;
  try {
    await client.fetchInbox(undefined, true);
    await client.fetchAnalytics(1, undefined, true);
    await client.fetchInbox("p");
    await client.fetchAnalytics(1, "p");
  } finally {
    globalThis.fetch = realFetch;
  }
  expect(asked.filter((u) => u.includes("/api/tasks/")).map((u) => u.includes("visible=1"))).toEqual([true, true, false, false]);
});
