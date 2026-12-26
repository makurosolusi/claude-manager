import { describe, expect, test } from "bun:test";
import {
  chatState, factsOfRow, projectState, requestState, stepState, stuck, STUCK_LIVE_MS, STUCK_MS,
  type ChatFacts, type RequestFacts, type WorkReason, type WorkState, type WorkView,
} from "../src/board/work.state.ts";
import type { ExitReason, TurnError } from "../src/host/host.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const iso = (min: number) => new Date(NOW + min * 60_000).toISOString();
const at = (min: number) => NOW + min * 60_000;

const chat = (over: Partial<ChatFacts> = {}): ChatFacts => ({
  status: "waiting", exit: null, turnOpen: false, workers: 0, shells: 0, budgetPaused: false, ownerStopped: false, approvals: [], asks: 0, lastEventAt: at(-5), ...over,
});
const exit = (reason: ExitReason, over: Partial<NonNullable<ChatFacts["exit"]>> = {}): ChatFacts["exit"] => ({ code: null, signal: null, at: iso(-10), reason, ...over });
const error = (over: Partial<TurnError> = {}): TurnError => ({ class: "api", message: "API error 500", at: iso(-3), next: "owner", ...over });
const of = (v: WorkView): [WorkState, WorkReason] => [v.state, v.reason];

/** Checks each row alone, then each neighbouring pair with the facts of both: the earlier row wins. */
function table<F>(rows: { name: string; facts: Partial<F>; is: [WorkState, WorkReason] }[], run: (facts: Partial<F>) => WorkView, pair: (upper: Partial<F>, lower: Partial<F>) => Partial<F>): void {
  test.each(rows.map((r) => [r.name, r] as const))("%s", (_name, r) => expect(of(run(r.facts))).toEqual(r.is));
  test.each(rows.slice(1).map((r, n) => [`${rows[n]!.name} beats ${r.name}`, rows[n]!, r] as const))("%s", (_name, upper, lower) => {
    expect(of(run(pair(upper.facts, lower.facts)))).toEqual(upper.is);
  });
}

describe("chatState: the table", () => {
  const rows: { name: string; facts: Partial<ChatFacts>; is: [WorkState, WorkReason] }[] = [
    { name: "1 pending approval", facts: { approvals: [{ kind: "tool", at: at(-2) }] }, is: ["waiting", "approval"] },
    { name: "2 crash with a resume ahead", facts: { status: "exited", exit: exit("crash"), resumeAt: iso(1) }, is: ["paused", "resuming"] },
    { name: "3 crash", facts: { status: "exited", exit: exit("crash") }, is: ["failed", "crash"] },
    { name: "4 switching connection", facts: { lastTurnOk: false, lastError: error({ retrying: true }) }, is: ["working", "switching"] },
    { name: "5 turn open", facts: { status: "working", turnOpen: true }, is: ["working", "turn"] },
    { name: "6 workers running", facts: { workers: 2 }, is: ["working", "workers"] },
    { name: "7 last turn failed", facts: { lastTurnOk: false, lastError: error() }, is: ["failed", "turn-failed"] },
    { name: "8 filed question open", facts: { asks: 1 }, is: ["waiting", "question"] },
    { name: "9 budget exit, still paused", facts: { status: "suspended", exit: exit("budget"), budgetPaused: true }, is: ["paused", "budget"] },
    { name: "10 connection exit", facts: { status: "suspended", exit: exit("connection") }, is: ["paused", "connection"] },
    { name: "11 stopped by the owner", facts: { status: "suspended", exit: exit("owner"), ownerStopped: true }, is: ["paused", "stopped"] },
    { name: "12 any other suspend", facts: { status: "suspended", exit: exit("reaped") }, is: ["paused", "asleep"] },
    { name: "13 else", facts: {}, is: ["idle", "ready"] },
  ];
  // A chat has one exit: in a pair the upper row's facts stay and the lower row adds the rest.
  table<ChatFacts>(rows, (f) => chatState(chat(f), NOW), (upper, lower) => ({ ...lower, ...upper }));

  test("a question or a plan or terminal prompt waits too; the oldest one names the reason", () => {
    expect(of(chatState(chat({ approvals: [{ kind: "question", at: 5 }] }), NOW))).toEqual(["waiting", "question"]);
    for (const kind of ["plan", "terminal"] as const) expect(of(chatState(chat({ approvals: [{ kind, at: 5 }] }), NOW))).toEqual(["waiting", "approval"]);
    expect(chatState(chat({ approvals: [{ kind: "tool", at: 9 }, { kind: "question", at: 5 }] }), NOW)).toMatchObject({ reason: "question", since: 5 });
  });

  test("every crash reason and a host cut mid-work fail; a resume time that passed no longer counts", () => {
    for (const r of ["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"] as const) expect(of(chatState(chat({ status: "exited", exit: exit(r) }), NOW))).toEqual(["failed", "crash"]);
    expect(of(chatState(chat({ status: "suspended", exit: exit("cut", { problem: "interrupted" }) }), NOW))).toEqual(["failed", "crash"]);
    expect(of(chatState(chat({ status: "exited", exit: exit("crash"), resumeAt: iso(-1) }), NOW))).toEqual(["failed", "crash"]);
  });

  test("a resume ahead carries its time; no other state does", () => {
    expect(chatState(chat({ status: "exited", exit: exit("crash"), resumeAt: iso(1) }), NOW).until).toBe(iso(1));
    expect(chatState(chat({ status: "exited", exit: exit("crash"), resumeAt: iso(-1) }), NOW)).not.toHaveProperty("until");
    expect(chatState(chat({ status: "working", turnOpen: true, resumeAt: iso(1) }), NOW)).not.toHaveProperty("until");
  });

  test("starting is a turn, a shell alone is work, and a calm error is no failure", () => {
    expect(of(chatState(chat({ status: "starting" }), NOW))).toEqual(["working", "turn"]);
    expect(of(chatState(chat({ shells: 1 }), NOW))).toEqual(["working", "shell"]);
    expect(of(chatState(chat({ shells: 1, workers: 1 }), NOW))).toEqual(["working", "workers"]);
    expect(of(chatState(chat({ lastTurnOk: false, lastError: error({ next: "ignore" }) }), NOW))).toEqual(["idle", "ready"]);
  });

  test("a died child's failure is past once a child is back; an API failure on a live chat stays", () => {
    const failed = (cls: TurnError["class"], started: number) => of(chatState(chat({ lastTurnOk: false, lastError: error({ class: cls }), conn: { id: null, name: null, fp: null, source: "login", at: iso(started) } }), NOW));
    expect(failed("exit", -1)).toEqual(["idle", "ready"]);
    expect(failed("stream", -1)).toEqual(["idle", "ready"]);
    // Started before the failure and still alive: the answer that broke off stands.
    expect(failed("stream", -30)).toEqual(["failed", "turn-failed"]);
    expect(failed("api", -30)).toEqual(["failed", "turn-failed"]);
  });

  test("a filed question does not hide running work: working, with asks above 0", () => {
    expect(chatState(chat({ workers: 2, asks: 1 }), NOW)).toEqual({ state: "working", reason: "workers", since: null, workers: 2, asks: 1 });
  });

  test("a budget cut mid-work is the budget's pause, not a crash, though the host marks it interrupted", () => {
    const cut = { status: "suspended" as const, exit: exit("budget", { problem: "interrupted", cut: { by: "budget" } }), lastTurnOk: false, lastError: error({ class: "interrupted", next: undefined }) };
    expect(of(chatState(chat({ ...cut, budgetPaused: true }), NOW))).toEqual(["paused", "budget"]);
    expect(of(chatState(chat(cut), NOW))).toEqual(["paused", "asleep"]);
  });

  test("a chat parked with no usable connection is paused, though its last turn failed", () => {
    expect(of(chatState(chat({ status: "suspended", exit: exit("connection"), resumeAt: iso(30), lastTurnOk: false, lastError: error({ class: "limit" as TurnError["class"], next: undefined }) }), NOW))).toEqual(["paused", "connection"]);
  });

  test("since and detail come from the fact that won", () => {
    expect(chatState(chat({ status: "exited", exit: exit("crash", { detail: "exit code 1" }) }), NOW)).toMatchObject({ since: at(-10), detail: "exit code 1" });
    expect(chatState(chat({ lastTurnOk: false, lastError: error() }), NOW)).toMatchObject({ since: at(-3), detail: "API error 500" });
    expect(chatState(chat(), NOW).since).toBe(at(-5));
  });
});

const idle: WorkView = { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 };
const step = (status: TaskStatus, over: Partial<RequestFacts["steps"][number]> = {}) => ({ status, parked: false, liveRun: false, ...over });
const request = (over: Partial<RequestFacts> = {}): RequestFacts => ({ status: "todo", why: null, steps: [], liveRuns: 0, endedRuns: 0, approvals: 0, asks: 0, current: false, chat: idle, ...over });
const paused = (reason: WorkReason): WorkView => ({ ...idle, state: "paused", reason, since: at(-10) });

describe("requestState: the table", () => {
  const rows: { name: string; facts: Partial<RequestFacts>; is: [WorkState, WorkReason] }[] = [
    { name: "1 done", facts: { status: "done" }, is: ["done", "finished"] },
    { name: "2 approval of one of its runs", facts: { approvals: 1 }, is: ["waiting", "approval"] },
    { name: "3 live run", facts: { liveRuns: 1 }, is: ["working", "workers"] },
    { name: "4 open question", facts: { asks: 1 }, is: ["waiting", "question"] },
    { name: "5 blocked step", facts: { steps: [step("blocked")] }, is: ["failed", "blocked"] },
    { name: "6 chat paused by the budget, started", facts: { endedRuns: 1, chat: paused("budget") }, is: ["paused", "budget"] },
    { name: "7 in review", facts: { status: "review" }, is: ["paused", "check"] },
    { name: "8 started, nothing running", facts: { status: "in_progress" }, is: ["paused", "quiet"] },
    { name: "9 never started", facts: {}, is: ["next", "not-started"] },
  ];
  table<RequestFacts>(rows, (f) => requestState(request(f)), (upper, lower) => ({ ...lower, ...upper }));

  test("cancelled is finished; the open turn on it is work; a live run on a step counts", () => {
    expect(of(requestState(request({ status: "cancelled" })))).toEqual(["done", "finished"]);
    expect(of(requestState(request({ current: true, asks: 1 })))).toEqual(["working", "turn"]);
    expect(requestState(request({ steps: [step("in_progress", { liveRun: true }), step("todo", { parked: true })] }))).toMatchObject({ state: "working", reason: "workers", workers: 1 });
  });

  test("a parked step waits on the owner, beats a blocked one, and stops counting once it is done", () => {
    expect(of(requestState(request({ steps: [step("todo", { parked: true }), step("blocked")] })))).toEqual(["waiting", "parked"]);
    expect(of(requestState(request({ steps: [step("done", { parked: true })] })))).toEqual(["paused", "check"]);
  });

  test("a failed chat, a lost connection and an owner stop hold a started request; asleep does not, nor one never started", () => {
    const failed: WorkView = { ...idle, state: "failed", reason: "crash", since: at(-10), detail: "exit code 1" };
    expect(requestState(request({ endedRuns: 1, chat: failed }))).toMatchObject({ state: "failed", reason: "crash", since: at(-10), detail: "exit code 1" });
    for (const r of ["connection", "stopped"] as const) expect(of(requestState(request({ status: "in_progress", chat: paused(r) })))).toEqual(["paused", r]);
    expect(of(requestState(request({ status: "in_progress", chat: paused("asleep") })))).toEqual(["paused", "quiet"]);
    expect(of(requestState(request({ chat: failed })))).toEqual(["next", "not-started"]);
  });

  test("all steps done waits for the check; a cancelled step is ignored, and only cancelled steps are not 'all done'", () => {
    expect(of(requestState(request({ steps: [step("done"), step("cancelled")] })))).toEqual(["paused", "check"]);
    expect(of(requestState(request({ steps: [step("done"), step("todo")] })))).toEqual(["paused", "quiet"]);
    expect(of(requestState(request({ steps: [step("cancelled")] })))).toEqual(["next", "not-started"]);
  });
});

describe("the owner's findings", () => {
  test("X7: finished work without steps is neither working nor not started", () => {
    expect(of(requestState(request({ endedRuns: 2 })))).toEqual(["paused", "quiet"]);
    expect(of(requestState(request({ status: "review", endedRuns: 2 })))).toEqual(["paused", "check"]);
  });

  test("X9: a chat whose open turn waits for his answer is waiting, not planning", () => {
    expect(of(chatState(chat({ status: "needs_you", turnOpen: true, approvals: [{ kind: "question", at: at(-1) }] }), NOW))).toEqual(["waiting", "question"]);
  });

  test("X13: a chat stopped by an error is failed, not paused", () => {
    expect(chatState(chat({ status: "exited", exit: exit("crash-loop") }), NOW).state).toBe("failed");
    expect(chatState(chat({ status: "suspended", exit: exit("reaped"), lastTurnOk: false, lastError: error() }), NOW).state).toBe("failed");
  });

  test("X14: with the limit off, an old budget stop no longer reads as paused by the budget", () => {
    const f = chat({ status: "suspended", exit: exit("budget"), budgetPaused: true });
    expect(of(chatState(f, NOW))).toEqual(["paused", "budget"]);
    expect(of(chatState({ ...f, budgetPaused: false }, NOW))).toEqual(["paused", "asleep"]);
  });

  test("B9: the chat's own approval does not make its requests wait", () => {
    const c = chatState(chat({ approvals: [{ kind: "tool", at: at(-1) }] }), NOW);
    expect(c.state).toBe("waiting");
    expect(of(requestState(request({ status: "in_progress", chat: c })))).toEqual(["paused", "quiet"]);
    expect(of(requestState(request({ status: "in_progress", chat: c, approvals: 1 })))).toEqual(["waiting", "approval"]);
  });

  test("B16: a request in progress with nothing running is paused, however long ago", () => {
    const c = chatState(chat({ lastEventAt: at(-9 * 60) }), NOW);
    expect(of(requestState(request({ status: "in_progress", steps: [step("in_progress"), step("todo")], endedRuns: 1, chat: c })))).toEqual(["paused", "quiet"]);
  });
});

test("projectState: waiting > failed > working > paused > idle, with the workers and questions of every chat", () => {
  const order: WorkView[] = [
    { ...idle, state: "waiting", reason: "approval" }, { ...idle, state: "failed", reason: "crash" }, { ...idle, state: "working", reason: "workers", workers: 2, asks: 1 }, paused("asleep"), idle,
  ];
  for (let n = 0; n < order.length; n++) expect(of(projectState(order.slice(n).reverse()))).toEqual(of(order[n]!));
  expect(projectState([...order, { ...idle, workers: 1, asks: 1 }])).toMatchObject({ state: "waiting", workers: 3, asks: 2 });
  expect(projectState([])).toEqual(idle);
});

test("stepState: done, a live run, parked, then the task's own status", () => {
  const s = (status: TaskStatus, parked = false, live = false) => stepState({ status, parked }, live);
  expect([s("done", true, true), s("cancelled", true, true)]).toEqual(["done", null]);
  expect([s("review", false, true), s("todo", true, true), s("blocked", false, true)]).toEqual(["doing", "doing", "doing"]);
  expect([s("todo", true), s("blocked", true)]).toEqual(["waiting", "waiting"]);
  expect([s("blocked"), s("review"), s("in_progress"), s("todo"), s("backlog")]).toEqual(["blocked", "review", "next", "next", "next"]);
});

test("stuck: silent past the limit, a longer one while a worker is live", () => {
  const live = { name: null, role: "coder", model: null, wstatus: "running", startedAt: 0, endedAt: null, outcome: null };
  expect(stuck({ runs: 0, updatedAt: NOW - STUCK_MS, lastRun: null }, NOW)).toBeNull();
  expect(stuck({ runs: 1, updatedAt: at(-20), lastRun: { ...live, endedAt: 1 } }, NOW)).toEqual({ live: false, idleMin: 20 });
  expect(stuck({ runs: 1, updatedAt: NOW - STUCK_LIVE_MS, lastRun: live }, NOW)).toBeNull();
  expect(stuck({ runs: 1, updatedAt: at(-61), lastRun: live }, NOW)).toEqual({ live: true, idleMin: 61 });
});

describe("factsOfRow", () => {
  const row = (over: Partial<ManagerRow> = {}): ManagerRow => ({
    id: "m1", cwd: "/p", projectKey: "p", brainKey: "p", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
    createdAt: iso(-60), lastEventAt: iso(-5), pid: 1, exit: null, restarts: [], ...over,
  });
  const state = (over: Partial<ManagerRow>) => of(chatState(factsOfRow(row(over)), NOW));

  test("a row of an older host gets the same state from what it holds", () => {
    expect(state({})).toEqual(["idle", "ready"]);
    expect(state({ status: "working" })).toEqual(["working", "turn"]);
    expect(state({ workers: 2 })).toEqual(["working", "workers"]);
    expect(state({ status: "needs_you" })).toEqual(["waiting", "approval"]);
    expect(state({ status: "exited", exit: exit("crash") })).toEqual(["failed", "crash"]);
    expect(state({ status: "suspended", exit: exit("owner") })).toEqual(["paused", "stopped"]);
    expect(state({ ownerStopHeld: true })).toEqual(["paused", "stopped"]);
  });

  test("the pending prompt gives its kind and time; a session busy in a terminal is working", () => {
    expect(chatState(factsOfRow(row({ status: "needs_you", waitingOn: { kind: "owner", what: "question", tool: "AskUserQuestion", since: iso(-2) } })), NOW)).toMatchObject({ state: "waiting", reason: "question", since: at(-2) });
    expect(state({ status: "suspended", exit: exit("owner"), outside: { status: "busy", lastTs: null, workers: 0 } })).toEqual(["working", "turn"]);
  });

  test("a budget exit is the budget's pause until the host marks it lifted", () => {
    expect(state({ status: "suspended", exit: exit("budget") })).toEqual(["paused", "budget"]);
    expect(state({ status: "suspended", exit: exit("budget", { lifted: true }) })).toEqual(["paused", "asleep"]);
  });
});
