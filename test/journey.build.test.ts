import { describe, expect, test } from "bun:test";
import { buildJourney, etaOf, fallbackSteps, plain, type JourneyInput } from "../src/board/journey.build.ts";
import type { RoleTime } from "../src/board/journey.types.ts";
import { BOUNCE_WHY, type Task, type TaskHistory, type TaskRun } from "../src/tasks/tasks.types.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only

let seq = 0;
const task = (over: Partial<Task>): Task => ({
  id: ++seq, parentId: null, project: "pk", cwd: "/w", managerId: "m", scope: "pk", title: "A task", body: "", status: "todo", why: null, priority: 2, source: "manager", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: T0, updatedAt: T0, startedAt: null, doneAt: null, ...over,
});
const run = (taskId: number, over: Partial<TaskRun> = {}): TaskRun => ({
  managerId: "m", runKey: `k${taskId}${over.startedAt ?? 0}`, taskId, agentId: null, name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, outcome: null,
  commits: [], evidence: null, startedAt: T0, endedAt: null, tokens: null, ...over,
});
const hist = (taskId: number, over: Partial<TaskHistory>): TaskHistory => ({ id: ++seq, taskId, at: T0, by: "host", kind: "status", field: "status", old: null, new: null, why: null, ref: null, ...over });
const times = (m: Record<string, [number, number, number]>): Map<string, RoleTime> => new Map(Object.entries(m).map(([k, [runs, med, p90]]) => [k, { runs, medianMs: med * MIN, p90Ms: p90 * MIN }]));

function input(over: Partial<JourneyInput> & { request: Task }): JourneyInput {
  return { now: T0 + 10 * MIN, steps: [], runs: new Map(), history: new Map(), approvals: [], times: new Map(), ...over };
}

describe("buildJourney steps", () => {
  test("maps task status to done / now / checking / next / waiting / stuck and counts done", () => {
    const request = task({ kind: "request", title: "Rapikan halaman Aktivitas", status: "in_progress" });
    const steps = [
      task({ parentId: request.id, title: "Tulis filter", status: "done", doneAt: T0 + MIN }),
      task({ parentId: request.id, title: "Pasang tampilan", status: "in_progress", startedAt: T0, assigneeRole: "coder" }),
      task({ parentId: request.id, title: "Cek hasil", status: "review" }),
      task({ parentId: request.id, title: "Rapikan menu", status: "todo" }),
      task({ parentId: request.id, title: "Pilih warna", status: "todo", assigneeName: "owner", why: "needs your pick" }),
      task({ parentId: request.id, title: "Kirim", status: "blocked", why: "no access" }),
      task({ parentId: request.id, title: "Dibatalkan", status: "cancelled" }),
    ];
    const j = buildJourney(input({ request, steps }));
    expect(j.steps.map((s) => s.state)).toEqual(["done", "now", "checking", "next", "waiting", "stuck"]);
    expect([j.done, j.total]).toEqual([1, 6]);
    expect(j.steps[5]).toMatchObject({ why: "no access" });
    expect(j.state).toBe("stuck");
    expect(j.waiting).toEqual(["Pilih warna (needs your pick)"]);
  });

  test("an open run makes a todo step 'now'; a done request is done with no ETA", () => {
    const request = task({ kind: "request", status: "done", doneAt: T0 });
    const step = task({ parentId: request.id, status: "todo" });
    const j = buildJourney(input({ request, steps: [step], runs: new Map([[step.id, [run(step.id)]]]), times: times({ coder: [5, 10, 20] }) }));
    expect(j.steps[0]!.state).toBe("now");
    expect(j.state).toBe("done");
    expect(j.eta).toBeNull();
  });

  test("a request left open in review whose every step is done is finished, never 'working' with N of N done", () => {
    const request = task({ kind: "request", status: "review" });
    const step = task({ parentId: request.id, status: "done", doneAt: T0 });
    const j = buildJourney(input({ request, steps: [step] }));
    expect([j.state, j.done, j.total]).toEqual(["done", 1, 1]);
    expect(j.eta).toBeNull();
    const asked = buildJourney(input({ request, steps: [step], approvals: ["waits on you: Bash"] }));
    expect(asked.state).toBe("waiting");
    expect(buildJourney(input({ request })).state).toBe("working"); // filed, no steps yet: still live
  });

  test("pending approvals wait on the owner and set the state", () => {
    const request = task({ kind: "request", status: "in_progress" });
    const j = buildJourney(input({ request, steps: [task({ parentId: request.id, status: "in_progress" })], approvals: ["waits on you: Bash"] }));
    expect(j.waiting).toEqual(["Your approval for Bash"]);
    expect(j.state).toBe("waiting");
  });

  test("asked is the owner's own words (history 'owner request'), else the title; ids are stripped", () => {
    const request = task({ kind: "request", title: "Fix T-12 login", status: "todo" });
    const withWords = buildJourney(input({ request, history: new Map([[request.id, [hist(request.id, { kind: "comment", new: "tolong  perbaiki\nlogin r-abcdef12", why: "owner request" })]]]) }));
    expect(withWords.asked).toBe("tolong perbaiki login");
    expect(withWords.title).toBe("Fix login");
    expect(buildJourney(input({ request })).asked).toBe("Fix login");
    expect(plain("x".repeat(300), 160)).toHaveLength(160);
  });
});

describe("fallbackSteps", () => {
  test("takes this manager's top-level plain tasks created from the request up to the next request", () => {
    const r1 = task({ kind: "request", createdAt: T0 });
    const r2 = task({ kind: "request", createdAt: T0 + 100 });
    const before = task({ createdAt: T0 - 5 });
    const a = task({ createdAt: T0 + 10 });
    const sub = task({ createdAt: T0 + 20, parentId: a.id });
    const cancelled = task({ createdAt: T0 + 30, status: "cancelled" });
    const b = task({ createdAt: T0 + 100 });
    const all = [r1, r2, before, a, sub, cancelled, b];
    expect(fallbackSteps(r1, [r1, r2], all).map((t) => t.id)).toEqual([a.id]);
    expect(fallbackSteps(r2, [r1, r2], all).map((t) => t.id)).toEqual([b.id]);
  });

  test("buildJourney reports the steps it was given", () => {
    const r = task({ kind: "request", createdAt: T0 });
    const a = task({ createdAt: T0 + 1, title: "Satu", status: "done", doneAt: T0 + 2 });
    const j = buildJourney(input({ request: r, steps: fallbackSteps(r, [r], [a]) }));
    expect([j.done, j.total, j.steps[0]!.title]).toEqual([1, 1, "Satu"]);
  });
});

describe("time left", () => {
  const request = task({ kind: "request", status: "in_progress" });
  const now = T0 + 4 * MIN;
  const running = task({ parentId: request.id, status: "in_progress", startedAt: T0, assigneeRole: "coder" });
  const next = task({ parentId: request.id, status: "todo", assigneeRole: "coder" });

  test("a running step counts down from the median and p90, the next step adds its own; enough runs = not partial", () => {
    const j = buildJourney(input({ request, steps: [running, next], now, times: times({ coder: [5, 10, 20] }) }));
    expect(j.eta).toEqual({ minMin: 6 + 10, maxMin: 16 + 20, partial: false });
  });

  test("floors of 1 and 2 minutes once the step ran past its median and p90", () => {
    const j = buildJourney(input({ request, steps: [running], now: T0 + 60 * MIN, times: times({ coder: [5, 10, 20] }) }));
    expect(j.eta).toEqual({ minMin: 1, maxMin: 2, partial: false });
  });

  test("fewer than 3 runs of a role, or a step whose role has no data, makes it partial", () => {
    expect(buildJourney(input({ request, steps: [running], now, times: times({ coder: [2, 10, 20] }) })).eta).toMatchObject({ partial: true });
    const noRole = task({ parentId: request.id, status: "todo" });
    expect(buildJourney(input({ request, steps: [running, noRole], now, times: times({ coder: [5, 10, 20] }) })).eta).toMatchObject({ partial: true });
  });

  test("a step in review uses the reviewer's measured time", () => {
    const review = task({ parentId: request.id, status: "review", assigneeRole: "coder", startedAt: T0 });
    const j = buildJourney(input({ request, steps: [review], now, times: times({ coder: [9, 50, 90], reviewer: [4, 8, 12] }) }));
    expect(j.eta).toEqual({ minMin: 4, maxMin: 8, partial: false });
  });

  test("no measured data: null, never a guess; waiting and stuck steps add nothing", () => {
    expect(buildJourney(input({ request, steps: [running, next], now })).eta).toBeNull();
    const owner = task({ parentId: request.id, status: "todo", assigneeName: "owner", assigneeRole: "coder" });
    expect(etaOf([{ step: { title: "x", state: "waiting" }, role: owner.assigneeRole, since: null }], now, times({ coder: [5, 10, 20] }))).toBeNull();
  });
});

describe("events", () => {
  test("plain sentences from runs and history, newest first, capped at 30", () => {
    const request = task({ kind: "request", status: "in_progress" });
    const step = task({ parentId: request.id, title: "Pasang tampilan", status: "in_progress" });
    const rows = [
      hist(step.id, { at: T0 + 5 * MIN, new: "review" }),
      hist(step.id, { at: T0 + 6 * MIN, new: "in_progress", why: BOUNCE_WHY }),
      hist(step.id, { at: T0 + 7 * MIN, new: "blocked", why: "no access" }),
      hist(step.id, { at: T0 + 8 * MIN, new: "done" }),
      hist(step.id, { at: T0 + 9 * MIN, kind: "comment", new: "ignored" }),
    ];
    const j = buildJourney(input({ request, steps: [step], history: new Map([[step.id, rows]]), runs: new Map([[step.id, [run(step.id, { startedAt: T0 + MIN }), run(step.id, { role: "reviewer", startedAt: T0 + 2 * MIN, endedAt: T0 + 3 * MIN, outcome: "failed" })]]]) }));
    expect(j.events.map((e) => [e.text, e.tone])).toEqual([
      ["Done: Pasang tampilan", "success"],
      ["Stuck: no access", "danger"],
      ["Sent back to fix: Pasang tampilan", "warning"],
      ["Done, being checked: Pasang tampilan", "info"],
      ["Stuck: Pasang tampilan", "danger"],
      ["Checker started: Pasang tampilan", "info"],
      ["Builder started: Pasang tampilan", "info"],
    ]);
    const many = Array.from({ length: 50 }, (_, n) => hist(step.id, { at: T0 + n, new: "done" }));
    expect(buildJourney(input({ request, steps: [step], history: new Map([[step.id, many]]) })).events).toHaveLength(30);
  });
});
