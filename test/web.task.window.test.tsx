import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import { TaskButtons, type TaskController } from "../src/web/components/task.body.tsx";
import { TaskOpen } from "../src/web/components/task.window.tsx";
import { taskOfLink, walkOf } from "../src/web/lib/task.open.ts";
import * as client from "../src/web/lib/tasks.client.ts";
import * as needsStore from "../src/web/lib/needs.store.ts";
import * as requests from "../src/web/lib/requests.store.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import type { Task, TaskDetail } from "../src/tasks/tasks.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { StepState } from "../src/board/board.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { TaskRow } from "../src/web/components/workspace.dock.work.row.tsx";
import { taskVerdict } from "../src/web/lib/tasks.verdict.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1772: a task opens in a window over the Workspace.

const task = (id: number, over: Partial<Task> = {}): Task => ({
  id, parentId: null, project: "-p", cwd: "/p", managerId: "m1", scope: "-p", title: `Job ${id}`, body: "", status: "todo", why: null, priority: 2, source: "owner", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: 0, startedAt: null, doneAt: null, ...over,
});
const detail = (id: number): TaskDetail => ({ task: task(id), history: [], historyNext: null, runs: [], evidence: [], subtasks: id === 2 ? [task(9, { parentId: 2 })] : [], bounces: 0 });

type Proto = { showModal?: () => void; close?: () => void; open?: boolean };
type Click = (e: object) => void;
const clicks = new Set<Click>();
let restore = () => {};
let root: Root | null = null;
let read: ReturnType<typeof spyOn<typeof client, "fetchTask">>;
/** Keys React found twice among siblings. It throws at the first, so a render that would loop fails here instead of never ending. */
const keyClashes: string[] = [];
let errors: ReturnType<typeof spyOn<Console, "error">>;

beforeAll(() => {
  const log = console.error;
  errors = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("same key")) return log(...args);
    keyClashes.push(String(args[1]));
    throw new Error(`two siblings share the key ${String(args[1])}`);
  });
  restore = installTinyDom();
  const proto = Object.getPrototypeOf(tinyBox()) as Proto;
  proto.showModal = function (this: Proto) { this.open = true; };
  proto.close = function (this: Proto) { this.open = false; };
  document.addEventListener = ((type: string, fn: Click) => { if (type === "click") clicks.add(fn); }) as typeof document.addEventListener;
  document.removeEventListener = ((_type: string, fn: Click) => { clicks.delete(fn); }) as typeof document.removeEventListener;
  Object.assign(globalThis, { CSS: { escape: (s: string) => s } });
});
afterAll(() => {
  const proto = Object.getPrototypeOf(tinyBox()) as Proto;
  delete proto.showModal;
  delete proto.close;
  document.addEventListener = () => {};
  document.removeEventListener = () => {};
  delete (globalThis as { CSS?: unknown }).CSS;
  restore();
  errors.mockRestore();
});
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = null;
  await Bun.sleep(5);
  read?.mockRestore();
});

async function mount(answer: (id: number) => Promise<TaskDetail> = async (id) => detail(id)) {
  read = spyOn(client, "fetchTask").mockImplementation(answer as typeof client.fetchTask);
  location.hash = "#/workspace?root=r&chat=c";
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(TaskOpen, { readOnly: false })));
  await Bun.sleep(10);
  return box;
}

/** A click on a link with `href`; `walk` is its list, `inside` a link in the window. */
async function click(href: string, { walk, inside, page, extra, focused }: { walk?: string; inside?: boolean; page?: boolean; extra?: object; focused?: string[] } = {}) {
  let prevented = false;
  const a = {
    isConnected: true, focus: () => focused?.push(href),
    getAttribute: (k: string) => (k === "href" ? href : null),
    hasAttribute: (k: string) => k === "data-task-page" && !!page,
    closest: (sel: string): unknown => {
      if (sel === "a[href]") return a;
      if (sel === "[data-task-window]") return inside ? {} : null;
      if (sel === "[data-task-walk]") return walk ? { getAttribute: () => walk } : null;
      return null;
    },
  };
  flushSync(() => clicks.forEach((fn) => fn({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: a, preventDefault: () => { prevented = true; }, ...extra })));
  await Bun.sleep(10);
  return { prevented, a };
}
const LINK = "#/workspace?root=r&chat=c&view=tasks&task=T-2";

/** The `role` of each button that reads `text`: null is a button in sight, "menuitem" one under "⋯". */
function roles(node: Node, text: string): (string | null)[] {
  const own = node.nodeName === "BUTTON" && node.textContent === text ? [(node as Element).getAttribute("role")] : [];
  return [...own, ...[...node.childNodes].flatMap((c) => roles(c, text))];
}

/** The icon at the start of each button that reads `text`; undefined is a button of words only. */
function iconsOf(node: Node, text: string): (string | undefined)[] {
  const own = node.nodeName === "BUTTON" && node.textContent === text ? [(node.childNodes[0] as Element).getAttribute?.("class")?.split(" ").at(-1)] : [];
  return [...own, ...[...node.childNodes].flatMap((c) => iconsOf(c, text))];
}

test("the drawer's decisions wear the same icons as the window's; its other buttons are words only", () => {
  const html = (status: Task["status"]) => {
    const d = { ...detail(2), task: task(2, { status }) };
    const c = { d, busy: false, press: () => {}, verdict: taskVerdict(d, undefined, 0) } as unknown as TaskController;
    return renderToStaticMarkup(createElement(TaskButtons, { c, chat: null, readOnly: false }));
  };
  expect(html("review")).toMatch(/lucide-check".*<\/svg>Done<\/button>.*lucide-undo-2".*<\/svg>Not right yet<\/button>/);
  expect(html("blocked")).toContain("<button");
  expect(html("blocked")).not.toContain("<svg");
});

test("only links to one task count", () => {
  expect(taskOfLink(LINK)).toBe(2);
  expect(taskOfLink("#/workspace?tasks=1&task=7")).toBe(7);
  expect(taskOfLink("#/tasks?task=T-3")).toBe(3);
  for (const other of ["#/tasks", "#/workspace?root=r&chat=c", "#/requests?task=T-2", "https://example.test/x", null]) expect(taskOfLink(other)).toBeNull();
  expect(walkOf("4 2 9", 2)).toEqual([4, 2, 9]);
  expect(walkOf("4 9", 2)).toEqual([2]);
  expect(walkOf(undefined, 2)).toEqual([2]);
});

test("a row of the Tasks card stays a real link and names its section as the walk", () => {
  const board: Board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], debt: [], card: null, steps: [{ id: "T-3", text: "Three", state: "review" }, { id: "T-4", text: "Four", state: "next" }, { id: "T-5", text: "Five", state: "next" }] };
  const html = renderToStaticMarkup(createElement(WorkBody, { board }));
  expect([...html.matchAll(/data-task-walk="([^"]*)"/g)].map((m) => m[1])).toEqual(["3", "4 5", "4 5"]);
  expect(html).toContain('href="#/');
});

test("a plain click opens the task and keeps the address", async () => {
  const box = await mount();
  expect(box.textContent).toBe("");
  const { prevented } = await click(LINK);
  expect(prevented).toBe(true);
  expect(location.hash).toBe("#/workspace?root=r&chat=c");
  expect(box.textContent).toContain("Job 2");
  expect(box.textContent).toContain("Open in Tasks");
  expect(box.textContent).not.toContain("1 of");
});

test("a modified or middle click stays the browser's", async () => {
  const box = await mount();
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }, { defaultPrevented: true }]) {
    expect((await click(LINK, { extra })).prevented).toBe(false);
  }
  expect(box.textContent).toBe("");
});

test("without the Workspace nothing listens, so a link is a plain link", async () => {
  await mount();
  flushSync(() => root!.unmount());
  await Bun.sleep(10);
  expect(clicks.size).toBe(0);
});

test("Previous and Next walk the list it was opened from", async () => {
  const box = await mount();
  await click(LINK, { walk: "5 2 8" });
  expect(box.textContent).toContain("2 of 3");
  flushSync(() => press(box, "Next"));
  await Bun.sleep(10);
  expect(box.textContent).toContain("Job 8");
  expect(box.textContent).toContain("3 of 3");
});

test("a subtask opens in the same window with a way back", async () => {
  const box = await mount();
  await click(LINK, { walk: "5 2 8" });
  const { prevented } = await click("#/workspace?view=tasks&task=T-9", { inside: true });
  expect(prevented).toBe(true);
  expect(box.textContent).toContain("Job 9");
  expect(box.textContent).not.toContain("of 3");
  flushSync(() => press(box, "Back to Job 2"));
  await Bun.sleep(10);
  expect(box.textContent).toContain("Job 2");
  expect(box.textContent).toContain("2 of 3");
});

test("while the manager checks, nothing is asked of him and the decisions wait under \"⋯\"; on his turn they are buttons", async () => {
  // With a manager it is the manager's to check; his own request whose manager is gone is his.
  const review = async (id: number) => ({ ...detail(id), task: task(id, { status: "review", assigneeName: "rafi", source: "manager" }) });
  let box = await mount(review);
  await click(LINK);
  expect(box.textContent).toContain("Nothing you need to do.");
  expect(box.textContent).toContain("T-2 · Rafi · Made");
  expect(roles(box, "Not right yet")).toEqual(["menuitem"]);
  flushSync(() => root!.unmount());
  await Bun.sleep(5);
  read.mockRestore();
  const view = { items: [{ kind: "finished", keys: ["finished:2:at"] }] } as unknown as NeedsView;
  const needs = spyOn(needsStore, "useNeeds").mockReturnValue({ view } as ReturnType<typeof needsStore.useNeeds>);
  box = await mount(review);
  await click(LINK);
  needs.mockRestore();
  expect(box.textContent).not.toContain("Nothing you need to do.");
  expect(roles(box, "Done")).toEqual([null]);
  expect(roles(box, "Not right yet")).toEqual([null]);
  expect(iconsOf(box, "Done")).toEqual(["lucide-check"]);
  expect(iconsOf(box, "Not right yet")).toEqual(["lucide-undo-2"]);
  flushSync(() => root!.unmount());
  await Bun.sleep(5);
  read.mockRestore();
  box = await mount(async (id) => ({ ...detail(id), task: task(id, { status: "review", assigneeName: "rafi", managerId: null }) }));
  await click(LINK);
  expect(box.textContent).toContain("Ready for your check");
  expect(box.textContent).not.toContain("Nothing you need to do.");
  expect(roles(box, "Done")).toEqual([null]);
});

test("a subtask opened from a list names its parent once that was read", async () => {
  const box = await mount(async (id) => ({ ...detail(id), task: task(id, { parentId: id === 9 ? 2 : null }) }));
  await click("#/workspace?view=tasks&task=T-9");
  expect(box.textContent).toContain("Parent T-2");
  await click(LINK);
  await click("#/workspace?view=tasks&task=T-9");
  expect(box.textContent).toContain("Parent Job 2");
});

test("closing returns the focus to the clicked row", async () => {
  const box = await mount();
  const focused: string[] = [];
  await click(LINK, { focused });
  flushSync(() => press(box, "Close"));
  await Bun.sleep(10);
  expect(focused).toEqual([LINK]);
  expect(box.textContent).toBe("");
});

test("a list drawn anew gives the focus to the same link", async () => {
  const box = await mount();
  const focused: string[] = [];
  const { a } = await click(LINK);
  a.isConnected = false;
  const find = spyOn(document, "querySelector").mockImplementation(((sel: string) => ({ focus: () => focused.push(sel) })) as typeof document.querySelector);
  flushSync(() => press(box, "Close"));
  await Bun.sleep(10);
  find.mockRestore();
  expect(focused).toEqual([`a[href="${LINK}"]`]);
});

test("a chat link in the window closes it and is followed", async () => {
  const box = await mount();
  await click(LINK);
  expect((await click("#/workspace?root=r&chat=m1", { inside: true })).prevented).toBe(false);
  expect(box.textContent).toBe("");
});

test("a task that is gone says so, and a failed read offers to try again", async () => {
  let box = await mount(async () => { throw new FilesError("GET", "/api/tasks/2", 404, "no such task"); });
  await click(LINK);
  expect(box.textContent).toContain("This task no longer exists.");
  expect(box.textContent).not.toContain("Try again");
  flushSync(() => root!.unmount());
  await Bun.sleep(5);
  read.mockRestore();
  let fail = true;
  box = await mount(async (id) => { if (fail) throw new Error("offline"); return detail(id); });
  await click(LINK);
  expect(box.textContent).toContain("Could not read the task: offline");
  fail = false;
  flushSync(() => press(box, "Try again"));
  await Bun.sleep(10);
  expect(box.textContent).toContain("Job 2");
});

test("the window says what the row says, and asks nothing of him for work that is not his to check", () => {
  const managers = [{ id: "m1", callName: "Rafi", projectKey: "-p", status: "waiting" }] as ManagerRow[];
  const rowSays = (state: StepState, his = false, why?: string) =>
    renderToStaticMarkup(createElement(TaskRow, { item: { step: { id: "T-2", text: "Job 2", state, owner: "rafi", ...(why ? { why } : {}) } }, now: 0, his }));
  // A row of the Tasks card is never his own request (My requests has those), so the manager made this one.
  const windowSays = (status: Task["status"], his = false, why: string | null = null, source: Task["source"] = "manager") =>
    taskVerdict({ task: task(2, { status, why, assigneeName: "rafi", source }), history: [], runs: [] }, managers, 0, false, his);
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    for (const [state, status] of [["doing", "in_progress"], ["review", "review"]] as const) expect(rowSays(state)).toContain(windowSays(status).title);
    expect(windowSays("review")).toMatchObject({ level: "info", quiet: true });
    expect(windowSays("review").buttons.map((b) => b.act)).toEqual(["accept", "sendBack"]);
    expect(windowSays("review", true).title).toBe(lang === "en" ? "Ready for your check" : "Siap Anda periksa");
    expect(windowSays("review", true).quiet).toBeUndefined();
    expect(windowSays("review", false, null, "owner")).toEqual(windowSays("review"));
    expect(rowSays("review", true)).toContain(lang === "en" ? "See if the result" : "Cek apakah hasilnya");
    // Blocked and not started keep the details' longer sentence: the same reason and name, neither says work runs.
    expect(rowSays("blocked", false, "No mail key")).toContain("No mail key");
    expect(windowSays("blocked", false, "No mail key").title).toContain("No mail key");
    expect(rowSays("next")).toContain("Rafi");
    expect(windowSays("todo").title).toContain("Rafi");
    expect(windowSays("todo").title).not.toBe(windowSays("in_progress").title);
  }
  setCurrentLang("en");
});

// Two parts under one key made React mount his words anew for ever: the page froze. The guard above ends that at once.
test("an owner request opens once: no two parts share a key, and his words are read once", async () => {
  const words = spyOn(requests, "readDetail").mockImplementation((async () => ({ messages: [{ at: 1, text: "my own words", pictures: [] }] })) as unknown as typeof requests.readDetail);
  const box = await mount(async (id) => ({ ...detail(id), task: task(id, { kind: "request" }), proofs: { items: [], total: 0 } }));
  await click(LINK);
  const reads = words.mock.calls.length;
  words.mockRestore();
  expect(keyClashes).toEqual([]);
  expect(reads).toBe(1);
  expect(box.textContent!.split("my own words")).toHaveLength(2);
});

test("a request shows its words once; different words from him stay beside the description", async () => {
  const long = `Make   the export faster ${"and keep every column of the sheet ".repeat(8)}`.trim();
  const times = (box: Node, part: string) => box.textContent!.split(part).length - 1;
  const show = async (body: string, said?: string) => {
    const history = said === undefined ? [] : [{ id: 1, taskId: 2, at: 0, by: "host", kind: "comment", field: null, old: null, new: said, why: "owner request", ref: null }];
    const box = await mount(async (id) => ({ ...detail(id), task: task(id, { kind: "request", body }), history: history as TaskDetail["history"] }));
    await click(LINK);
    return box;
  };
  const unmount = async () => { flushSync(() => root!.unmount()); await Bun.sleep(5); read.mockRestore(); };
  // The history under "Details" repeats his words as "Comment: …"; only the text above it counts.
  const above = (box: Node) => ({ textContent: box.textContent!.split("Details")[0]! }) as Node;
  for (const [body, said, part] of [["Fix the\n\nlogin page", undefined, "Fix the"], ["Fix the\n\nlogin page", "Fix the login page ", "Fix the"], [long, undefined, "Make "], [long, long, "Make "]] as const) {
    const box = await show(body, said);
    expect(times(above(box), part)).toBe(1);
    expect(box.textContent).toContain(body);
    await unmount();
  }
  const box = await show("The manager's summary", "my own words");
  expect(above(box).textContent).toContain("The manager's summary");
  expect(above(box).textContent).toContain("my own words");
});

test("the missing merge is told under Details, not in the window's header", async () => {
  const box = await mount(async (id) => ({ ...detail(id), task: task(id, { status: "review" }) }));
  await click(LINK);
  const text = box.textContent!;
  expect(text.split("merge not detected")).toHaveLength(2);
  expect(text.indexOf("merge not detected")).toBeGreaterThan(text.indexOf("Details"));
});
