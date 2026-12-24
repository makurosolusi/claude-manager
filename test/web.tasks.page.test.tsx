import { afterEach, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as analytics from "../src/web/components/tasks.analytics.tsx";
import { TasksView } from "../src/web/components/tasks.view.tsx";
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
    expect(html).not.toContain("#/workspace?");
  }
});

test("no This project switch", () => {
  const { html } = page("", true);
  expect(html).not.toContain("All projects");
  expect(html).not.toContain("This project");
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
