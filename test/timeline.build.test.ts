import { expect, test } from "bun:test";
import { buildTimeline, type TimelineHistoryInput, type TimelineInput, type TimelineTaskInput } from "../src/board/timeline.build.ts";
import type { TimelineState } from "../src/tasks/timeline.types.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";

const row = (at: number, over: Partial<TimelineHistoryInput>): TimelineHistoryInput =>
  ({ at, kind: "status", field: "status", old: null, new: null, why: null, ref: null, ...over });
const created = (at: number, status: TaskStatus = "todo") => row(at, { kind: "created", field: null, new: status });
const moved = (at: number, old: TaskStatus, to: TaskStatus, over: Partial<TimelineHistoryInput> = {}) => row(at, { old, new: to, ...over });
const decided = (at: number, act: string, ref: string | null = null) => row(at, { kind: "field", field: "decision", new: act, ref });

const task = (over: Partial<TimelineTaskInput> = {}): TimelineTaskInput =>
  ({ id: 1, createdAt: 10, closedAt: null, assigneeName: null, history: [created(10)], runs: [], questions: [], ...over });
const build = (over: Partial<TimelineInput> = {}) =>
  buildTimeline({ ...task(), request: false, steps: [], firstMessageAt: null, now: 100, ...over });
const p = (from: number, to: number | null, state: TimelineState) => ({ from, to, state });

test("a plain task goes from received to done", () => {
  const got = build({
    request: true, firstMessageAt: 5,
    history: [created(10), moved(20, "todo", "in_progress"), moved(40, "in_progress", "done")],
    runs: [{ startedAt: 20, endedAt: 40 }],
  });
  expect(got.pieces).toEqual([p(5, 10, "received"), p(10, 20, "next"), p(20, 40, "working")]);
  expect(got.marks).toEqual([{ at: 40, kind: "finished" }]);
});

test("the time before a first row that is not `created` is unknown", () => {
  expect(build({ history: [moved(30, "todo", "blocked")] }).pieces).toEqual([p(10, 30, "unknown"), p(30, null, "stuck")]);
  expect(build({ history: [] }).pieces).toEqual([p(10, null, "unknown")]);
  expect(build({ history: [], closedAt: 50 }).pieces).toEqual([p(10, 50, "unknown")]);
});

test("a row whose old status differs leaves that stretch unknown", () => {
  const got = build({ history: [created(10), moved(20, "todo", "blocked"), moved(50, "review", "todo")] });
  expect(got.pieces).toEqual([p(10, 20, "next"), p(20, 50, "unknown"), p(50, null, "next")]);
});

test("held until the next status row, and undo puts the earlier hold back", () => {
  const history = [created(10), moved(20, "todo", "backlog", { ref: "decide:later" }), decided(20, "later")];
  const resumed = build({ history: [...history, moved(60, "backlog", "todo")] });
  expect(resumed.pieces).toEqual([p(10, 20, "next"), p(20, 60, "later"), p(60, null, "next")]);
  expect(resumed.marks).toEqual([{ at: 20, kind: "put_off" }]);
  const undone = build({ history: [...history, decided(30, "keep", JSON.stringify({ hold: { until: 90 } })), decided(40, "undo")] });
  expect(undone.pieces).toEqual([p(10, 20, "next"), p(20, 30, "later"), p(30, 40, "kept"), p(40, null, "later")]);
});

test("an open question means waiting for the owner", () => {
  const questions = [{ askedAt: 20, closedAt: 30 }];
  const want = [p(10, 20, "next"), p(20, 30, "waiting"), p(30, null, "next")];
  expect(build({ questions }).pieces).toEqual(want);
  expect(build({ questions, request: true }).pieces).toEqual(want);
});

test("parked on the owner while the assignee is the owner", () => {
  const assignee = (at: number, old: string | null, to: string | null) => row(at, { kind: "field", field: "assigneeName", old, new: to });
  const got = build({ history: [created(10), assignee(20, null, "owner"), assignee(30, "owner", null)] });
  expect(got.pieces).toEqual([p(10, 20, "next"), p(20, 30, "waiting"), p(30, null, "next")]);
  expect(build({ request: true, assigneeName: "owner" }).pieces).toEqual([p(10, null, "waiting")]);
});

test("reopened after done leaves a gap", () => {
  const got = build({
    history: [created(10), moved(20, "todo", "done"), moved(50, "done", "todo", { ref: "decide:reopen" }), decided(50, "reopen")],
  });
  expect(got.pieces).toEqual([p(10, 20, "next"), p(50, null, "next")]);
  expect(got.marks).toEqual([{ at: 20, kind: "finished" }, { at: 50, kind: "sent_back" }]);
});

test("cancelled ends the bar", () => {
  const got = build({ request: true, history: [created(10), moved(20, "todo", "cancelled")] });
  expect(got.pieces).toEqual([p(10, 20, "next")]);
  expect(got.marks).toEqual([{ at: 20, kind: "cancelled" }]);
});

test("sent back once by a bounce", () => {
  const got = build({
    history: [created(10), moved(20, "todo", "review"), moved(30, "review", "in_progress", { why: "bounce" })],
  });
  expect(got.pieces).toEqual([p(10, 20, "next"), p(20, 30, "checking"), p(30, null, "next")]);
  expect(got.marks).toEqual([{ at: 30, kind: "sent_back" }]);
});

test("a request reads its state from its steps, and each step has its own life", () => {
  const step = task({
    id: 2, createdAt: 20, history: [created(20), moved(30, "todo", "in_progress"), moved(50, "in_progress", "done")],
    runs: [{ startedAt: 30, endedAt: 50 }],
  });
  const got = build({ request: true, steps: [step] });
  expect(got.pieces).toEqual([p(10, 30, "next"), p(30, 50, "working"), p(50, null, "checking")]);
  expect(got.steps).toEqual([{ id: 2, pieces: [p(20, 30, "next"), p(30, 50, "working")], marks: [{ at: 50, kind: "finished" }] }]);
});

test("the current state replaces the last piece from `since`", () => {
  const current = { state: "working" as const, since: 40 };
  expect(build({ current }).pieces).toEqual([p(10, 40, "next"), p(40, null, "working")]);
  expect(build({ current: { ...current, since: 1 } }).pieces).toEqual([p(10, null, "working")]);
});

test("the current state without `since` starts now, and an equal one changes nothing", () => {
  expect(build({ current: { state: "paused", since: null } }).pieces).toEqual([p(10, 100, "next"), p(100, null, "paused")]);
  expect(build({ current: { state: "next", since: 40 } }).pieces).toEqual([p(10, null, "next")]);
});
