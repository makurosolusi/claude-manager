import { describe, expect, test } from "bun:test";
import { boardSummary, buildBoard, buildCard } from "../../src/board/board.build.ts";
import { BOARD_LINE_MAX, type BoardInput, type BoardTask, type NowRow } from "../../src/board/board.types.ts";

const NOW = Date.parse("2026-01-02T00:00:00Z");
const task = (id: number, status: BoardTask["status"], extra: Partial<BoardTask> = {}): BoardTask => ({ id, title: `task ${id}`, status, priority: 2, ...extra });
const row = (extra: Partial<NowRow> = {}): NowRow => ({ kind: "worker", who: "coder", task: "", last: "bun test", stalled: false, ...extra });
const input = (extra: Partial<BoardInput> = {}): BoardInput => ({
  managerId: "m1", now: NOW, working: false, managerLast: "thinking", tasks: [], runs: [], workers: [], shells: [], unverified: [], questions: [],
  skipped: 0, git: null, doneRecords: [], stalled: false, prevCard: null, ...extra,
});
const cardOf = (i: BoardInput) => buildCard(i, buildBoard(i));

describe("steps", () => {
  test("map status, order by rank then priority then id, owner and why", () => {
    const b = buildBoard(input({ tasks: [
      task(5, "todo", { priority: 1 }), task(2, "todo", { priority: 1 }), task(4, "blocked", { why: "needs key" }), task(3, "review", { assigneeRole: "coder" }),
      task(1, "in_progress", { assigneeName: "ann", assigneeRole: "coder" }), task(6, "cancelled"), task(7, "backlog"),
    ], runs: [{ taskId: 1, workerKey: "ann" }] }));
    expect(b.steps.map((s) => `${s.id}:${s.state}`)).toEqual(["T-1:doing", "T-3:review", "T-4:blocked", "T-2:next", "T-5:next", "T-7:next"]);
    expect(b.steps[0]?.owner).toBe("ann");
    expect(b.steps[1]?.owner).toBe("coder");
    expect(b.steps[2]?.why).toBe("needs key");
  });
  test("Doing is live work only: a worker that ended leaves its task out of Doing", () => {
    const tasks = [task(1, "in_progress"), task(2, "in_progress"), task(3, "review"), task(4, "review")];
    const b = buildBoard(input({ tasks, runs: [{ taskId: 1, workerKey: "w1" }, { taskId: 4, workerKey: "w4" }] }));
    expect(b.steps.map((s) => `${s.id}:${s.state}`)).toEqual(["T-1:doing", "T-2:next", "T-3:review", "T-4:doing"]);
  });
  test("done tasks show only when done after the previous card", () => {
    const prevCard = { at: new Date(NOW - 1000).toISOString(), state: "done" as const, done: [], debt: [], next: [], open: 0 };
    const b = buildBoard(input({ prevCard, tasks: [task(1, "done", { doneAt: NOW - 5000 }), task(2, "done", { doneAt: NOW - 10 })] }));
    expect(b.steps.map((s) => s.id)).toEqual(["T-2"]);
  });
});

describe("now", () => {
  test("a working manager always has a row; worker task comes from runs", () => {
    const b = buildBoard(input({ working: true, managerLast: "", tasks: [task(9, "in_progress")], workers: [row()], runs: [{ taskId: 9, workerKey: "coder" }] }));
    expect(b.now[0]).toMatchObject({ kind: "manager", last: "thinking" });
    expect(b.now[1]?.task).toBe("T-9 task 9");
  });
  test("an idle manager has no rows", () => expect(buildBoard(input()).now).toEqual([]));
});

describe("debt", () => {
  test("each source becomes one debt, texts stay one short line", () => {
    const long = "x".repeat(300);
    const b = buildBoard(input({
      unverified: [{ rid: "r1", text: long }], questions: ["waits on you: Bash"], skipped: 2,
      git: { unpushed: 3, noUpstream: false, unreleased: 4, todo: 1 },
    }));
    expect(b.debt.map((d) => d.kind)).toEqual(["unverified", "question", "unpushed", "unreleased", "todo", "skipped"]);
    expect(b.debt[0]?.ref).toBe("r1");
    expect(b.debt[0]?.verify).toBeUndefined();
    for (const d of b.debt) expect(d.text.length).toBeLessThanOrEqual(BOARD_LINE_MAX);
  });
  test("an unverified report keeps its text and carries its verify facts", () => {
    const verify = { who: "coder", model: "opus", risk: "high" as const, reasons: ["data"], verified: 1, claims: 3 };
    const b = buildBoard(input({ unverified: [{ rid: "r1", text: "Unverified: coder report (opus)", verify }] }));
    expect(b.debt).toEqual([{ kind: "unverified", text: "Unverified: coder report (opus)", ref: "r1", verify }]);
  });
  test("no upstream is unpushed debt; null git is none", () => {
    expect(buildBoard(input({ git: { unpushed: null, noUpstream: true, unreleased: 0, todo: 0 } })).debt.map((d) => d.kind)).toEqual(["unpushed"]);
    expect(buildBoard(input()).debt).toEqual([]);
  });
});

describe("card state", () => {
  const debtGit = { unpushed: 1, noUpstream: false, unreleased: 0, todo: 0 };
  test.each<[string, Partial<BoardInput>, "done" | "done-debt" | "open"]>([
    ["internal debt only (unpushed, unreleased, skipped, unverified)", { git: { ...debtGit, unreleased: 4 }, skipped: 2, unverified: [{ rid: "r", text: "t" }] }, "done"],
    ["internal debt does not hide running work", { git: debtGit, workers: [row()] }, "open"],
    ["a pending owner approval", { questions: ["waits on you: Bash"] }, "done-debt"],
    ["an owner ask beats running work", { questions: ["waits on you: Bash"], workers: [row()] }, "done-debt"],
    ["running worker", { workers: [row()] }, "open"],
    ["running shell", { shells: [row({ kind: "shell" })] }, "open"],
    ["unfinished step", { tasks: [task(1, "todo")] }, "open"],
    ["blocked step", { tasks: [task(1, "blocked")] }, "open"],
    ["only the manager working", { working: true }, "done"],
    ["all steps done", { tasks: [task(1, "done", { doneAt: NOW })] }, "done"],
    ["nothing at all", {}, "done"],
  ])("%s -> %s", (_n, extra, want) => {
    expect(cardOf(input(extra)).state).toBe(want);
  });
  test("invariant: done implies no debt and nothing open", () => {
    const cases: Partial<BoardInput>[] = [{}, { git: debtGit }, { workers: [row()] }, { tasks: [task(1, "todo")] }, { questions: ["q"] }, { skipped: 1 }, { unverified: [{ rid: "r", text: "t" }] }];
    for (const c of cases) {
      const i = input(c);
      const b = buildBoard(i);
      const card = buildCard(i, b);
      if (card.state === "done") {
        expect(card.debt).toEqual([]);
        expect(b.now.filter((r) => r.kind !== "manager")).toEqual([]);
        expect(b.steps.every((s) => s.state === "done")).toBe(true);
      }
    }
  });
  test("open counts unfinished steps plus running workers and shells, not the manager row", () => {
    expect(cardOf(input()).open).toBe(0);
    expect(cardOf(input({ tasks: [task(1, "todo"), task(2, "blocked"), task(3, "done", { doneAt: NOW })], workers: [row()], shells: [row({ kind: "shell" })] })).open).toBe(4);
    expect(cardOf(input({ git: debtGit, workers: [row()] })).open).toBe(1);
  });
  test("a running worker and the step of its task count once; a run with no open step adds one", () => {
    const linked = row({ task: "T-1 task 1" });
    expect(cardOf(input({ tasks: [task(1, "in_progress")], workers: [linked] })).open).toBe(1);
    expect(cardOf(input({ tasks: [task(1, "in_progress"), task(2, "todo")], workers: [linked] })).open).toBe(2);
    expect(cardOf(input({ tasks: [task(1, "in_progress")], workers: [row({ task: "T-9 other" })] })).open).toBe(2);
    expect(cardOf(input({ tasks: [task(1, "in_progress")], workers: [linked] })).state).toBe("open");
  });
  test("done lists finished task titles and report lines, no ids; empty when nothing was done", () => {
    const prevCard = { at: new Date(NOW - 1000).toISOString(), state: "done" as const, done: [], debt: [], next: [], open: 0 };
    const c = cardOf(input({ prevCard, tasks: [task(2, "done", { doneAt: NOW - 1 })], doneRecords: ["fixed login"] }));
    expect(c.done).toEqual(["task 2", "fixed login"]);
    expect(cardOf(input({ prevCard })).done).toEqual([]);
  });
  test("next is live todo tasks by priority, grouped by owner, max 3 plus nextMore", () => {
    const tasks = [task(1, "todo", { priority: 3 }), task(2, "todo", { priority: 0 }), task(3, "todo", { priority: 1 }), task(4, "todo", { priority: 2 })];
    const c = cardOf(input({ tasks }));
    expect(c.next).toEqual(["task 2", "task 3", "task 4"]);
    expect(c.nextMore).toBe(1);
    const owned = [task(1, "todo", { priority: 0, assigneeName: "ann" }), task(2, "todo", { priority: 1, assigneeRole: "coder" }), task(3, "todo", { priority: 2, assigneeName: "ann" })];
    expect(cardOf(input({ tasks: owned })).next).toEqual(["task 1 (ann)", "task 3 (ann)", "task 2 (coder)"]);
    expect(cardOf(input({ tasks: owned })).nextMore).toBeUndefined();
  });
  test("next never falls back to anything but live todo tasks", () => {
    const c = cardOf(input({ tasks: [task(1, "backlog"), task(2, "done", { doneAt: NOW }), task(3, "in_progress")] }));
    expect(c.next).toEqual([]);
    expect(c.nextMore).toBeUndefined();
  });
});

describe("boardSummary", () => {
  test("running row with minutes, progress and debt", () => {
    const i = input({ tasks: [task(1, "in_progress"), task(2, "done", { doneAt: NOW })], workers: [row({ elapsedMin: 12, expectedMin: 45 })], skipped: 2, git: { unpushed: 1, noUpstream: false, unreleased: 0, todo: 0 } });
    const s = boardSummary(buildBoard(i), false);
    expect(s).toMatchObject({ line: 'coder: running "bun test" 12/45m · 1/2 · 2 things left to tidy', done: 1, total: 2, debt: 2, card: null, step: "T-1 task 1" });
  });
  test("a pending question wins", () => {
    expect(boardSummary(buildBoard(input({ questions: ["waits on you: Bash"], workers: [row()] })), false).line).toBe("Waiting on you: Bash");
  });
  test("done card with internal debt stays a plain Done; the board still counts the debt", () => {
    const i = input({ skipped: 1 });
    const b = buildBoard(i);
    const card = buildCard(i, b);
    expect(card.debt).toEqual([]);
    expect(boardSummary({ ...b, card }, false)).toMatchObject({ line: "Done · 1 thing left to tidy", debt: 1, card: "done" });
  });
  test("the card carries only the owner's questions", () => {
    const i = input({ questions: ["waits on you: Bash"], skipped: 1 });
    expect(buildCard(i, buildBoard(i)).debt).toEqual([{ kind: "question", text: "waits on you: Bash" }]);
  });
  test("stalled from the argument or a row", () => {
    expect(boardSummary(buildBoard(input()), true).stalled).toBe(true);
    expect(boardSummary(buildBoard(input({ workers: [row({ stalled: true })] })), false).stalled).toBe(true);
  });
  test("line is at most 120 chars with no newline", () => {
    const i = input({ workers: [row({ who: "w".repeat(80), last: "line one\nline two ".repeat(20), elapsedMin: 1, expectedMin: 2 })], questions: [] });
    const { line } = boardSummary(buildBoard(i), false);
    expect(line.length).toBeLessThanOrEqual(BOARD_LINE_MAX);
    expect(line).not.toContain("\n");
    const q = boardSummary(buildBoard(input({ questions: [`waits on you: ${"a\n".repeat(200)}`] })), false).line;
    expect(q.length).toBeLessThanOrEqual(BOARD_LINE_MAX);
    expect(q).not.toContain("\n");
  });
});
