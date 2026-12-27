import { describe, expect, test } from "bun:test";
import { autoTaskFor, autoTitle, containment, explicitRef, linkLaunch, type LaunchInfo, type LinkLookup } from "../src/tasks/tasks.link.ts";
import { FUZZY_WINDOW_MS, type Task } from "../src/tasks/tasks.types.ts";

const NOW = 1_000_000_000_000; // test-only fixed clock
let nextId = 1;
const task = (o: Partial<Task> = {}): Task => ({
  id: nextId++, parentId: null, project: "p", cwd: "/p", managerId: "m", scope: "m:0", title: "t", body: "", status: "todo", why: null, priority: 2,
  source: "manager", extId: null, assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null,
  unverified: false, createdAt: NOW, updatedAt: NOW, startedAt: null, doneAt: null, ...o,
});
const launch = (o: Partial<LaunchInfo> = {}): LaunchInfo => ({ managerId: "m", project: "p", scope: "m:0", description: "", brief: "", name: null, now: NOW, ...o });
const lookup = (tasks: Task[], live: readonly number[] = tasks.map((t) => t.id)): LinkLookup => ({
  hasLiveRun: (id) => live.includes(id),
  byId: (id) => tasks.find((t) => t.id === id) ?? null,
  byExt: (scope, ext) => tasks.find((t) => t.scope === scope && t.extId === ext) ?? null,
  open: tasks.filter((t) => t.status !== "done" && t.status !== "cancelled"),
});

describe("explicit refs", () => {
  test("task: T-12 and task: #3 are read; the order in the text decides", () => {
    expect(explicitRef("Task: T-12\nfix it")).toEqual({ id: 12 });
    expect(explicitRef("task: #3")).toEqual({ ext: "3" });
    expect(explicitRef("task: #3 see task: T-9")).toEqual({ ext: "3" });
    expect(explicitRef("see task: #3 and task: T-9")).toEqual({ ext: "3" });
    expect(explicitRef("see task: T-9 first\nTask: #3")).toEqual({ ext: "3" });
    expect(explicitRef("T-12 without the prefix")).toBeNull();
  });
  test("a labelled line may have a list mark and bold; a quoted one is only a mention", () => {
    for (const line of ["- **Task:** T-7 (step 2)", "* task: T-7", "  **Task**: T-7", "TASK: T-7"]) expect(explicitRef(`as in task: T-1\n${line}`)).toEqual({ id: 7 });
    for (const line of ["> Task: T-7", "`task: T-7`"]) expect(explicitRef(`${line}\nTask: T-8`)).toEqual({ id: 8 });
  });
  test("a fenced or deeply indented line is neither a label nor a mention", () => {
    for (const text of ["```\nTask: T-1\n```", "~~~md\nsee task: T-1\n~~~", "````\n```\nTask: T-1\n````", "```\nnever closed\nTask: T-1", "    Task: T-1", "\tTask: T-1", "  \t- task: T-1"]) {
      expect(explicitRef(text)).toBeNull();
    }
    expect(explicitRef("```\r\nTask: T-1\r\n```\r\nTask: T-2")).toEqual({ id: 2 });
    expect(explicitRef("Task: T-2\n```\nTask: T-1\n```")).toEqual({ id: 2 });
    expect(explicitRef("```task: T-1``` inline\nTask: T-2")).toEqual({ id: 2 });
    expect(explicitRef("  - Task: T-2")).toEqual({ id: 2 });
  });
  test("a fenced example of a finished task starts a new task", () => {
    const done = task({ status: "done", title: "zzz" });
    expect(linkLaunch(launch({ brief: `Example:\n\`\`\`\nTask: T-${done.id}\n\`\`\`` }), lookup([done]))).toMatchObject({ link: "auto" });
  });
  test("T-n of another project counts as unknown: the next label, then the normal rules", () => {
    const foreign = task({ project: "other", status: "done", title: "zzz" });
    const own = task({ title: "zzz" });
    expect(linkLaunch(launch({ brief: `Task: T-${foreign.id}` }), lookup([foreign]))).toMatchObject({ link: "auto" });
    expect(linkLaunch(launch({ brief: `Task: T-${foreign.id}\nTask: T-${own.id}` }), lookup([foreign, own]))).toEqual({ taskId: own.id, link: "explicit" });
  });
  test("empty and very long text without a reference: null, fast", () => {
    const long = ["x".repeat(200_000), " ".repeat(200_000), "\n".repeat(200_000), "task: ".repeat(33_000)];
    const from = performance.now();
    for (const text of ["", ...long]) expect(explicitRef(text)).toBeNull();
    expect(performance.now() - from).toBeLessThan(50);
  });
  test("a number quoted further down never beats the header, and leaves a finished task alone", () => {
    const done = task({ status: "done" });
    const mine = task({ extId: "284" });
    const brief = `Task: #284\n\nan example of a header: task: T-${done.id} first`;
    expect(linkLaunch(launch({ brief }), lookup([done, mine]))).toEqual({ taskId: mine.id, link: "explicit" });
  });
  test("an unknown or cancelled label gives way to the next labelled line, never to a mention", () => {
    const open = task({ title: "zzz" });
    const cancelled = task({ status: "cancelled" });
    const brief = `Task: #999\nTask: T-${cancelled.id}\ntask: T-${open.id}`;
    expect(linkLaunch(launch({ brief }), lookup([open, cancelled]))).toEqual({ taskId: open.id, link: "explicit" });
    expect(linkLaunch(launch({ brief: `Task: #999\nas in task: T-${open.id}` }), lookup([open]))).toMatchObject({ link: "auto" });
  });
  test("without a labelled line a mention counts only for an open task of the same project", () => {
    const open = task({ title: "zzz" });
    const brief = (t: Task) => `do it as in task: T-${t.id}`;
    expect(linkLaunch(launch({ brief: brief(open) }), lookup([open]))).toEqual({ taskId: open.id, link: "explicit" });
    const not = [{ status: "done" as const }, { status: "cancelled" as const }, { project: "other" }].map((o) => task({ title: "zzz", ...o }));
    for (const t of not) {
      expect(linkLaunch(launch({ brief: brief(t) }), lookup([t]))).toMatchObject({ link: "auto" });
      expect(linkLaunch(launch({ description: brief(t) }), lookup([t]))).toMatchObject({ link: "auto" });
    }
  });
  test("T-n links any status but cancelled, a done task included; #n looks in this manager's scope", () => {
    const done = task({ status: "done" });
    const mirrored = task({ extId: "3", scope: "m:0" });
    const look = lookup([done, mirrored, task({ extId: "3", scope: "other:0" })]);
    expect(linkLaunch(launch({ brief: `task: T-${done.id}` }), look)).toEqual({ taskId: done.id, link: "explicit" });
    expect(linkLaunch(launch({ brief: "task: #3" }), look)).toEqual({ taskId: mirrored.id, link: "explicit" });
    const cancelled = task({ status: "cancelled", title: "zzz" });
    expect(linkLaunch(launch({ brief: `task: T-${cancelled.id}` }), lookup([cancelled]))).toMatchObject({ link: "auto" });
  });
});

describe("owner name", () => {
  test("an open task of this manager whose assignee is the worker's name", () => {
    const mine = task({ assigneeName: "ana", title: "unrelated words" });
    expect(linkLaunch(launch({ name: "ana", description: "other" }), lookup([mine, task({ assigneeName: "ana", managerId: "x" })]))).toEqual({ taskId: mine.id, link: "owner" });
  });
});

describe("fuzzy containment (§18.3)", () => {
  test("|title ∩ text| / |title|", () => {
    expect(containment("fix login bug", "please fix the login page bug now")).toBe(1);
    expect(containment("", "x")).toBe(0);
  });
  test("0.59 does not link, 0.6 does", () => {
    // 3 of 5 title words = 0.6; 59 of 100 = 0.59
    const t60 = task({ title: "alpha beta gamma delta epsilon" });
    expect(linkLaunch(launch({ description: "alpha beta gamma" }), lookup([t60]))).toEqual({ taskId: t60.id, link: "fuzzy" });
    const words = Array.from({ length: 100 }, (_, i) => `w${i}`);
    const t59 = task({ title: words.join(" ") });
    expect(linkLaunch(launch({ description: words.slice(0, 59).join(" ") }), lookup([t59]))).toMatchObject({ link: "auto" });
    expect(linkLaunch(launch({ description: words.slice(0, 60).join(" ") }), lookup([t59]))).toEqual({ taskId: t59.id, link: "fuzzy" });
  });
  test("the newest match wins; done, in_progress and stale tasks are excluded", () => {
    const old = task({ title: "build the parser", updatedAt: NOW - 10 });
    const newer = task({ title: "build the parser", updatedAt: NOW - 5 });
    const l = launch({ description: "build the parser" });
    expect(linkLaunch(l, lookup([old, newer]))).toEqual({ taskId: newer.id, link: "fuzzy" });
    expect(linkLaunch(l, lookup([task({ title: "build the parser", status: "done" })]))).toMatchObject({ link: "auto" });
    expect(linkLaunch(l, lookup([task({ title: "build the parser", status: "in_progress" })]))).toMatchObject({ link: "auto" });
    const idle = task({ title: "build the parser", status: "in_progress" }); // marked in_progress by the manager, no run on it
    expect(linkLaunch(l, lookup([idle], []))).toEqual({ taskId: idle.id, link: "fuzzy" });
    const owned = task({ title: "other", status: "in_progress", assigneeName: "ana" });
    expect(linkLaunch(launch({ name: "ana", description: "x" }), lookup([owned], []))).toEqual({ taskId: owned.id, link: "owner" });
    expect(linkLaunch(l, lookup([task({ title: "build the parser", updatedAt: NOW - FUZZY_WINDOW_MS - 1 })]))).toMatchObject({ link: "auto" });
  });
  test("only the brief's first 300 characters count", () => {
    const t = task({ title: "rare marker" });
    expect(linkLaunch(launch({ brief: `${"x ".repeat(200)}rare marker` }), lookup([t]))).toMatchObject({ link: "auto" });
  });
});

describe("loose matches", () => {
  test("never attach to a document card or a note, by name or by title; a Task: line still does", () => {
    const cards = [{ kind: "plan" as const }, { kind: "research" as const }, { source: "brain" as const }]
      .map((o) => task({ title: "build the parser", assigneeName: "wkr", ...o }));
    expect(linkLaunch(launch({ description: "build the parser", name: "wkr" }), lookup(cards, []))).toMatchObject({ link: "auto" });
    expect(linkLaunch(launch({ brief: `task: T-${cards[0]!.id}` }), lookup(cards))).toEqual({ taskId: cards[0]!.id, link: "explicit" });
  });
});

describe("auto-create and same-turn dedupe", () => {
  test("the title is the description, else the brief's first line, ≤200", () => {
    expect(linkLaunch(launch({ description: "Write docs" }), lookup([]))).toEqual({ create: { title: "Write docs", status: "in_progress" }, link: "auto" });
    expect(autoTitle({ description: "", brief: "\n  Goal: ship it\nmore" })).toBe("Goal: ship it");
    expect(autoTitle({ description: "y".repeat(300), brief: "" })).toHaveLength(200);
  });
  test("a TaskCreate subject attaches to this turn's matching auto task", () => {
    const auto = task({ source: "auto", title: "fix login bug" });
    expect(autoTaskFor("Fix the login bug in auth", [auto])?.id).toBe(auto.id);
    expect(autoTaskFor("write the docs", [auto])).toBeNull();
    expect(autoTaskFor("fix login bug", [{ ...auto, extId: "1" }])).toBeNull();
  });
});
