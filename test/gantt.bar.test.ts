import { describe, expect, test } from "bun:test";
import type { TimelineBar, TimelinePiece } from "../src/tasks/timeline.types.ts";
import { percentOf, shapeOf, sideOf } from "../src/web/lib/gantt.bar.ts";

const NOW = 1000;
const bar = (pieces: TimelinePiece[], closedAt: number | null = null, extra: Partial<TimelineBar> = {}): TimelineBar => ({
  id: 1, title: "a task", state: "next", status: "todo", askedAt: 100, closedAt, pieces, marks: [], ...extra,
});
const waited: TimelinePiece = { from: 100, to: 300, state: "next" };

describe("gantt bar", () => {
  test("solid from the first working or checking piece, the wait before it apart", () => {
    const worked = bar([waited, { from: 300, to: 400, state: "checking" }, { from: 400, to: null, state: "working" }]);
    expect(shapeOf(worked, NOW)).toEqual({ askedAt: 100, workFrom: 300, end: NOW, open: true, recorded: true });
  });

  test("never started has no work start", () => {
    expect(shapeOf(bar([{ from: 100, to: null, state: "next" }]), NOW)).toEqual({ askedAt: 100, workFrom: null, end: NOW, open: true, recorded: true });
  });

  test("closed with no recorded work says the start is not recorded", () => {
    expect(shapeOf(bar([waited], 300), NOW)).toEqual({ askedAt: 100, workFrom: null, end: 300, open: false, recorded: false });
  });

  test("an open one with an unknown past is not called never started", () => {
    const late = bar([{ from: 100, to: 500, state: "unknown" }, { from: 500, to: null, state: "stuck" }]);
    expect(shapeOf(late, NOW)).toMatchObject({ workFrom: null, open: true, recorded: false });
  });

  test("percent is finished steps of those counted, none without steps", () => {
    expect(percentOf(bar([], null, { progress: { done: 1, total: 3 } }))).toBe(33);
    expect(percentOf(bar([], null, { progress: { done: 199, total: 200 } }))).toBe(99);
    expect(percentOf(bar([], null, { progress: { done: 0, total: 1 } }))).toBe(0);
    expect(percentOf(bar([]))).toBeNull();
  });

  test("a bar outside the view names the edge", () => {
    const s = shapeOf(bar([waited], 300), NOW);
    expect(sideOf(s, { from: 300, to: 900 })).toBe("left");
    expect(sideOf(s, { from: 0, to: 100 })).toBe("right");
    expect(sideOf(s, { from: 200, to: 900 })).toBeNull();
  });
});
