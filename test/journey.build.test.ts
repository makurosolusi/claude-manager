import { describe, expect, test } from "bun:test";
import { buildJourney, etaOf, plain, type JourneyInput } from "../src/board/journey.build.ts";
import type { RoleTime } from "../src/board/journey.types.ts";
import type { WorkView } from "../src/board/work.state.ts";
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

const chat: WorkView = { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 };

function input(over: Partial<JourneyInput> & { request: Task }): JourneyInput {
  return { now: T0 + 10 * MIN, steps: [], runs: new Map(), history: new Map(), approvals: [], asks: [], current: false, chat, times: new Map(), ...over };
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
    const runs = new Map([[steps[1]!.id, [run(steps[1]!.id)]]]);
    const j = buildJourney(input({ request, steps, runs }));
    expect(j.steps.map((s) => s.state)).toEqual(["done", "now", "checking", "next", "waiting", "stuck"]);
    expect([j.done, j.total]).toEqual([1, 6]);
    expect(j.steps[5]).toMatchObject({ why: "no access" });
    expect(j.state).toBe("working");
    expect(j.waiting).toEqual(["Pilih warna (needs your pick)"]);
    const ended = buildJourney(input({ request, steps })); // the helper is gone: its step waits again and the owner's pick comes first
    expect(ended.steps[1]!.state).toBe("next");
    expect(ended.state).toBe("waiting");
    expect(buildJourney(input({ request, steps: steps.filter((s) => s.assigneeName !== "owner") })).state).toBe("stuck");
  });

  test("an open run makes a todo step 'now'; a done request is done with no ETA", () => {
    const request = task({ kind: "request", status: "done", doneAt: T0 });
    const step = task({ parentId: request.id, status: "todo" });
    const j = buildJourney(input({ request, steps: [step], runs: new Map([[step.id, [run(step.id)]]]), times: times({ coder: [5, 10, 20] }) }));
    expect(j.steps[0]!.state).toBe("now");
    expect(j.state).toBe("done");
    expect(j.eta).toBeNull();
  });

  test("a request left open in review whose every step is done only waits for its check, never 'working' with N of N done", () => {
    const request = task({ kind: "request", status: "review" });
    const step = task({ parentId: request.id, status: "done", doneAt: T0 });
    const j = buildJourney(input({ request, steps: [step] }));
    expect([j.state, j.work?.reason, j.done, j.total]).toEqual(["paused", "check", 1, 1]);
    expect(j.eta).toBeNull();
    const asked = buildJourney(input({ request, steps: [step], approvals: ["Bash"] }));
    expect(asked.state).toBe("waiting");
  });

  test("no steps: the request itself is the one step once it has begun, in its own state", () => {
    const own = (over: Partial<Task>, more: Partial<JourneyInput> = {}) => {
      const j = buildJourney(input({ request: task({ kind: "request", title: "Bangun", ...over }), ...more }));
      return [j.state, j.steps.map((s) => s.state)];
    };
    expect(own({ status: "todo" })).toEqual(["next", []]);
    expect(own({ status: "todo" }, { current: true })).toEqual(["working", ["now"]]);
    expect(own({ status: "in_progress" })).toEqual(["paused", ["next"]]);
    expect(own({ status: "blocked", why: "no access" })).toEqual(["stuck", ["stuck"]]);
    expect(own({ status: "todo", assigneeName: "owner" })).toEqual(["waiting", ["waiting"]]);
  });

  test("the state's own words carry no ids", () => {
    const j = buildJourney(input({ request: task({ kind: "request", status: "blocked", why: "waits for T-12" }) }));
    expect(j.work).toMatchObject({ state: "failed", reason: "blocked", detail: "waits for" });
  });

  test("pending approvals wait on the owner and set the state", () => {
    const request = task({ kind: "request", status: "in_progress" });
    const j = buildJourney(input({ request, steps: [task({ parentId: request.id, status: "in_progress" })], approvals: ["Bash"] }));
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

describe("time left", () => {
  const request = task({ kind: "request", status: "in_progress" });
  const now = T0 + 4 * MIN;
  const running = task({ parentId: request.id, status: "in_progress", startedAt: T0, assigneeRole: "coder" });
  const next = task({ parentId: request.id, status: "todo", assigneeRole: "coder" });
  const runs = new Map([[running.id, [run(running.id)]]]);

  test("a running step counts down from the median and p90, the next step adds its own; enough runs = not partial", () => {
    const j = buildJourney(input({ request, steps: [running, next], runs, now, times: times({ coder: [5, 10, 20] }) }));
    expect(j.eta).toEqual({ minMin: 6 + 10, maxMin: 16 + 20, partial: false });
  });

  test("steps running side by side count once: the longest", () => {
    const other = task({ parentId: request.id, status: "in_progress", assigneeRole: "tester" });
    const both = new Map([...runs, [other.id, [run(other.id, { role: "tester" })]]]);
    const j = buildJourney(input({ request, steps: [running, other, next], runs: both, now, times: times({ coder: [5, 10, 20], tester: [5, 30, 35] }) }));
    expect(j.eta).toEqual({ minMin: 26 + 10, maxMin: 31 + 20, partial: false });
  });

  test("floors of 1 and 2 minutes once the step ran past its median and p90", () => {
    const j = buildJourney(input({ request, steps: [running], runs, now: T0 + 60 * MIN, times: times({ coder: [5, 10, 20] }) }));
    expect(j.eta).toEqual({ minMin: 1, maxMin: 2, partial: false });
  });

  test("fewer than 3 runs of a role, or a step whose role has no data, makes it partial", () => {
    expect(buildJourney(input({ request, steps: [running], runs, now, times: times({ coder: [2, 10, 20] }) })).eta).toMatchObject({ partial: true });
    const noRole = task({ parentId: request.id, status: "todo" });
    expect(buildJourney(input({ request, steps: [running, noRole], runs, now, times: times({ coder: [5, 10, 20] }) })).eta).toMatchObject({ partial: true });
  });

  test("a step in review still needs its whole check: the reviewer's measured time, not less for the time its builder took", () => {
    const review = task({ parentId: request.id, status: "review", assigneeRole: "coder", startedAt: T0 });
    const j = buildJourney(input({ request, steps: [running, review], runs, now, times: times({ coder: [9, 50, 90], reviewer: [4, 8, 12] }) }));
    expect(j.eta).toEqual({ minMin: 46 + 8, maxMin: 86 + 12, partial: false });
  });

  test("nothing moving: no time left", () => {
    expect(buildJourney(input({ request, steps: [running, next], now, times: times({ coder: [5, 10, 20] }) }))).toMatchObject({ state: "paused", eta: null });
  });

  test("no measured data: null, never a guess; waiting and stuck steps add nothing", () => {
    expect(buildJourney(input({ request, steps: [running, next], runs, now })).eta).toBeNull();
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
