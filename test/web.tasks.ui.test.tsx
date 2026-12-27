import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TasksBoard } from "../src/web/components/tasks.board.tsx";
import { historyText } from "../src/web/components/tasks.drawer.tsx";
import { AttentionStrip } from "../src/web/components/tasks.attention.tsx";
import { TasksToolbar } from "../src/web/components/tasks.toolbar.tsx";
import { DEFAULT_FILTERS } from "../src/web/lib/tasks.view.ts";
import { attention, type Attention } from "../src/web/lib/tasks.signals.ts";
import { RemoteTasks, TasksList } from "../src/web/components/tasks.list.tsx";
import { createTask, fetchTasks, setPriority, setStatus, addComment } from "../src/web/lib/tasks.client.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { emptyCounts, REVIEW_STALE_MS, type InboxItem, type TaskHistory, type TaskListItem } from "../src/tasks/tasks.types.ts";

const NOW = 100 * REVIEW_STALE_MS;
const item = (id: number, over: Partial<TaskListItem> = {}): TaskListItem => ({
  id, parentId: null, project: "/p", cwd: "/p", managerId: "m1", scope: "m1:0", title: `Task ${id}`, body: "", status: "todo", why: null, priority: 2, source: "manager", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: NOW - 60_000, startedAt: null, doneAt: null,
  runs: 0, tokens: null, subtasks: 0, subtasksDone: 0, ...over,
});
const href = (id: number) => `#/workspace?view=tasks&task=T-${id}`;
const render = (el: React.ReactElement) => renderToStaticMarkup(el);

test("the board has a column per status, cards with chips, and Cancelled folded", () => {
  const html = render(createElement(TasksBoard, { now: NOW, href, counts: { ...emptyCounts(), todo: 1, review: 1, blocked: 1, cancelled: 1 }, items: [
    item(1), item(2, { status: "review", updatedAt: NOW - REVIEW_STALE_MS - 1, unverified: true, assigneeName: "ann", priority: 0 }),
    item(3, { status: "blocked", why: "worker lost" }), item(4, { status: "cancelled" }),
  ] }));
  for (const col of ["Backlog", "To do", "In progress", "Review", "Blocked", "Done"]) expect(html).toContain(`aria-label="${col}"`);
  expect(html).toContain("merge not detected");
  expect(html).toContain("unverified");
  expect(html).toContain("urgent");
  expect(html).toContain("ann");
  expect(html).toContain("worker lost");
  expect(html).toContain("Cancelled (1)");
  expect(html).toContain('href="#/workspace?view=tasks&amp;task=T-1"');
});

test("a stop by the watchdog is said in plain words, with the host's own text on hover", () => {
  const html = render(createElement(TasksBoard, { now: NOW, href, items: [item(1, { status: "blocked", why: "stopped by the watchdog" })] }));
  expect(html).toContain(">The app stopped the helper, which hung or was cut off<");
  expect(html).toContain('title="stopped by the watchdog"');
});

test("cards show the assignee's avatar and role chip, tokens with ≈ $ only when priced, and a count per column", () => {
  const items = [
    item(1, { assigneeName: "ann", assigneeRole: "coder", tokens: 12_000, costUsd: 0.42, runs: 1 }),
    item(2, { tokens: 3000, costUsd: null, runs: 1 }), item(3, { status: "review" }),
  ];
  const html = render(createElement(TasksBoard, { now: NOW, href, items, counts: { ...emptyCounts(), todo: 2, review: 1 } }));
  expect(html).toContain('data-avatar=');
  expect(html).toContain(">coder<");
  expect(html).toContain("12.0K tokens · ≈ $0.42");
  expect(html).toContain("3.0K tokens<");
  expect(html).not.toContain("$0.00");
  expect(html).toContain('aria-label="2 tasks"');
  // Roving focus: one card in the tab order; read-only (the default) cards are not draggable, an owner's are.
  expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  expect(html).toContain('draggable="false"');
  const owner = render(createElement(TasksBoard, { now: NOW, href, items, readOnly: false }));
  expect(owner).toContain('draggable="true"');
  expect(owner).toContain("Alt+Left or Right moves a card");
});

test("a card shows its newest run: worker, model, elapsed, and an outcome chip once it ended", () => {
  const lastRun = { name: "ann", role: "coder", model: "opus", wstatus: "running", startedAt: NOW - 5 * 60_000, endedAt: null, outcome: null };
  const live = render(createElement(TasksBoard, { now: NOW, href, items: [item(1, { status: "in_progress", runs: 1, lastRun })] }));
  expect(live).toContain("ann · opus");
  expect(live).toContain("running 5m");
  const done = render(createElement(TasksBoard, { now: NOW, href, items: [item(2, { status: "review", runs: 1, lastRun: { ...lastRun, endedAt: NOW - 60_000, outcome: "failed" } })] }));
  expect(done).toContain("4m");
  expect(done).toContain(">failed<");
  expect(render(createElement(TasksBoard, { now: NOW, href, items: [item(3)] }))).not.toContain("running");
});

test("a fresh Review task shows no merge chip", () => {
  expect(render(createElement(TasksBoard, { now: NOW, href, items: [item(1, { status: "review" })] }))).not.toContain("merge not detected");
});

test("the list shows id, status and a Load more only when there is a next page", () => {
  const props = { items: [item(7, { status: "in_progress", tokens: 12_000 })], href, now: NOW, onMore: () => {} };
  const html = render(createElement(TasksList, { ...props, more: true }));
  expect(html).toContain("T-7");
  expect(html).toContain("In progress");
  expect(html).toContain("Load more");
  expect(render(createElement(TasksList, { ...props, more: false }))).not.toContain("Load more");
});

test("remote rows say open only, name the machine and link out; none renders nothing", () => {
  const row = { machine: "office", href: "http://office.localhost:5858/#/workspace?view=tasks&task=5", task: { id: 5, title: "Ship it", status: "review" as const, priority: 1 as const, project: "/x", managerId: null, assigneeName: null, why: null, updatedAt: NOW } };
  const html = render(createElement(RemoteTasks, { rows: [row], now: NOW }));
  expect(html).toContain("open tasks only");
  expect(html).toContain("office");
  expect(html).toContain('target="_blank"');
  expect(render(createElement(RemoteTasks, { rows: [], now: NOW }))).toBe("");
});

test("history rows read in words, and a bounce says so", () => {
  const h = (over: Partial<TaskHistory>): TaskHistory => ({ id: 1, taskId: 1, at: 0, by: "host", kind: "status", field: null, old: "review", new: "in_progress", why: null, ref: null, ...over });
  expect(historyText(h({}))).toBe("Status: Review → In progress");
  expect(historyText(h({ why: "bounce" }))).toBe("Status: Review → In progress (not right yet)");
  expect(historyText(h({ why: "bounce", by: "owner:loopback" }))).toBe("Status: Review → In progress (you marked it not right yet)");
  expect(historyText(h({ kind: "comment", new: "hello" }))).toBe("Comment: hello");
  expect(historyText(h({ kind: "created" }))).toBe("Created");
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
function stub(): { calls: { url: string; method: string; body: unknown }[] } {
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/session") return Response.json({ write: true, token: "tok" });
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json({ items: [], next: null, counts: emptyCounts(), task: item(9), ok: true });
  }) as unknown as typeof fetch;
  return { calls };
}

test("reads put the filters in the query; empty values are dropped", async () => {
  const { calls } = stub();
  await fetchTasks({ project: "/p", status: "todo,review", q: "", limit: 50 });
  expect(calls[0]!.url).toBe("/api/tasks?project=%2Fp&status=todo%2Creview&limit=50");
});

test("writes post to the three task routes with the owner's input", async () => {
  const { calls } = stub();
  await createTask({ title: "A", body: "", priority: 1, cwd: "/p", managerId: "m1" });
  await setPriority(9, 0);
  await setStatus(9, "done", "review");
  await addComment(9, "please hurry");
  expect(calls.map((c) => [c.method, c.url])).toEqual([["POST", "/api/tasks"], ["POST", "/api/tasks/9/priority"], ["POST", "/api/tasks/9/status"], ["POST", "/api/tasks/9/comments"]]);
  expect(calls[2]!.body).toEqual({ status: "done", from: "review" });
  expect(calls[0]!.body).toMatchObject({ title: "A", priority: 1, cwd: "/p", managerId: "m1" });
  expect(calls[3]!.body).toEqual({ text: "please hurry" });
});

test("the tab renders its controls with accessible names, and hides New task when read-only", async () => {
  const { TasksView } = await import("../src/web/components/tasks.view.tsx");
  const recents = { live: [], past: [], loaded: true, more: false, loadMore: () => {} };
  const root = { id: "/p", name: "proj", path_display: "/p" };
  const html = (readOnly: boolean) => render(createElement(TasksView, { params: new URLSearchParams("view=tasks"), root, recents, readOnly }));
  const rw = html(false);
  for (const label of ["Search tasks", "Project", "Manager", "Agent"]) expect(rw).toContain(`aria-label="${label}"`);
  for (const text of ["Needs you", "Active", "All", "Docs", "Filters", "Board", "List", "This machine", "All machines", "New task"]) expect(rw).toContain(text);
  expect(rw).toContain('aria-keyshortcuts="/"');
  expect(rw).toContain('aria-keyshortcuts="n"');
  expect(rw).not.toContain('aria-label="Status"'); // status chips only in List view
  expect(html(true)).not.toContain("New task");
  const list = render(createElement(TasksView, { params: new URLSearchParams("view=tasks&mode=list"), root, recents, readOnly: false }));
  expect(list).toContain('aria-label="Status"');
});

const strip = (signals: Attention[], over: Partial<{ readOnly: boolean; limit: number; allHref: string }> = {}) =>
  render(createElement(AttentionStrip, { signals, now: NOW, readOnly: false, href, open: [{ id: 12, title: "Add login page" }], onChanged: () => {}, ...over }));

test("the For the team strip gives each card a reason and one main action, and never calls itself Needs you", () => {
  const review = item(1, { status: "review" });
  const items = [review, item(2, { status: "in_progress", runs: 0, updatedAt: 0 }), item(3, { managerId: null }), item(12, { title: "Add login page" })];
  const signals = attention(items, [{ ...inboxRow(5), text: "please add the login page with google" }], NOW);
  const html = strip(signals);
  expect(html).toContain("For the team");
  expect(html).not.toContain("Needs you");
  for (const text of ["The manager checks it", ">Done<", ">Not right yet<", "Looks like T-12 Add login page", "Merge into T-12", "Drop", "Nudge manager", "Nobody was told", "Open"]) expect(html).toContain(text);
  expect(strip(signals, { readOnly: true })).not.toContain(">Done<");
  const capped = strip(signals, { limit: 1, allHref: "#/needs" });
  expect(capped).toContain("See all 4");
  expect(capped).not.toContain("Nobody was told");
});

test("only a row the manager checks is quiet: info tone and an outline Done", () => {
  const look = (over: Parameters<typeof item>[1]) => {
    const html = strip(attention([item(1, { status: "review", updatedAt: NOW, ...over })], [], NOW));
    return [/text-tone-(\w+)-fg/.exec(html)![1], /<button[^>]*data-variant="(\w+)"[^>]*><svg[^>]*>(?:(?!<\/svg>).)*<\/svg>Done</.exec(html)![1]];
  };
  expect(look({})).toEqual(["info", "outline"]);
  expect(look({ source: "owner" })).toEqual(["info", "outline"]);
  expect(look({ source: "owner", managerId: null })).toEqual(["warning", "default"]);
  expect(look({ updatedAt: NOW - REVIEW_STALE_MS - 1 })).toEqual(["warning", "default"]);
});

test("each state line has its own picture right before its words, hidden from readers", () => {
  const card = (kind: "review" | "stuck" | "over" | "unassigned", id: number, quiet?: true) =>
    ({ kind, key: `${kind}:${id}`, task: item(id, {}), reason: `why ${id}`, ...(quiet && { quiet }) }) as Attention;
  const html = strip([card("review", 1), card("review", 2, true), card("stuck", 3), card("over", 4), card("unassigned", 5)]);
  const marks = [1, 2, 3, 4, 5].map((id) => new RegExp(`<svg[^>]*class="lucide (lucide-[\\w-]+)[^"]*"[^>]*aria-hidden="true"[^>]*>(?:(?!</svg>).)*</svg>why ${id}<`).exec(html)?.[1]);
  expect(marks.every(Boolean)).toBe(true);
  expect(new Set(marks).size).toBe(5);
});

/** The icon right before `words`; undefined when there is none or readers would hear it. */
const iconOf = (html: string, words: string) => new RegExp(`<svg[^>]*class="lucide lucide-([\\w-]+)[^"]*"[^>]*aria-hidden="true"[^>]*>(?:(?!</svg>).)*</svg>${words}<`).exec(html)?.[1];

test("Done and Not right yet each have an icon", () => {
  const html = strip(attention([item(1, { status: "review", updatedAt: NOW })], [], NOW));
  expect([iconOf(html, "Done"), iconOf(html, "Not right yet")]).toEqual(["check", "undo-2"]);
});

test("a board card's cost and subtasks each have an icon; neither line shows without its fact", () => {
  const board = (over: Partial<TaskListItem>) => render(createElement(TasksBoard, { now: NOW, href, items: [item(1, over)] }));
  const html = board({ subtasks: 3, tokens: 12_000 });
  expect([iconOf(html, "12.0K tokens"), iconOf(html, "3 subtasks")]).toEqual(["coins", "list-tree"]);
  expect(board({})).not.toContain("lucide-list-tree");
});

test("the view tabs each have an icon of their own, and the count stays after the name", () => {
  const html = render(createElement(TasksToolbar, {
    f: DEFAULT_FILTERS, go: () => {}, q: "", setQ: () => {}, searchRef: { current: null }, needs: 12, projectName: "p", managerIds: [], labelOf: String, agents: [], machines: false,
  }));
  expect(["Needs you", "Active", "All", "Docs"].map((name) => iconOf(html, name))).toEqual(["circle-question-mark", "activity", "layers", "file-text"]);
  expect(html).toContain('</svg>Needs you<span class="tabular-nums">(12)</span>');
});

test("an empty strip takes no room so the list moves up", () => {
  expect(strip([])).toBe("");
});

test("the full strip shows 20 cards, then Show more with how many are left", () => {
  const signals = attention(Array.from({ length: 25 }, (_, i) => item(i + 1, { status: "review" })), [], NOW);
  expect(signals).toHaveLength(25);
  const html = strip(signals);
  expect(html.match(/The manager checks it/g)).toHaveLength(20);
  expect(html).toContain("Show more (5 left)");
  expect(strip(signals, { limit: 3, allHref: "#/needs" })).not.toContain("Show more");
});

test("a doc card titled by its path shows its file name in words", () => {
  const html = render(createElement(TasksBoard, { now: NOW, href, items: [item(1, { status: "backlog", kind: "plan", title: "docs/plans/tasks-ux.md", doc: "docs/plans/tasks-ux.md" })] }));
  expect(html).toContain(">Tasks ux<");
});

const inboxRow = (id: number): InboxItem => ({ id, managerId: "m1", project: "/p", cwd: "/p", channel: "web", msgUuid: `u${id}`, text: `Please do thing ${id}`, at: NOW - 60_000, state: "open", taskId: null, nudgedAt: null, filedAt: null, filedBy: null });

test("the board keeps most of the viewport height whatever sits above it", () => {
  expect(render(createElement(TasksBoard, { now: NOW, href, items: [item(1)], counts: emptyCounts() }))).toContain("min-h-[max(20rem,75dvh)]");
});
