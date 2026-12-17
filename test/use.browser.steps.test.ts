import { describe, expect, test } from "bun:test";
import type { StepRow } from "../src/server/browser.steps.ts";
import { BrowserFeed, type BrowserStepFrame } from "../src/web/lib/use.browser.feed.ts";
import { mergeSteps, NO_STEPS, ROWS_MAX, STILLS_MAX, stepsOf, stillsOf } from "../src/web/lib/use.browser.steps.ts";

// test-only fixture
const row = (n: number, extra: Partial<StepRow> = {}): StepRow => ({ n, ts: 1000 + n, session: "s1", agent: "coder", profile: "p", target: "a.test/", verb: "click", decision: "allow", result: "ok", ...extra });

describe("merging bstep rows", () => {
  const have = stepsOf([row(0), row(1), row(2)]);

  test("rows that continue the list are appended", () => {
    const m = mergeSteps(have, { from: 3, rows: [row(3), row(4)] });
    expect(m.reload).toBe(false);
    expect(m.state.rows.map((r) => r.n)).toEqual([0, 1, 2, 3, 4]);
    expect(m.state.next).toBe(5);
  });

  test("rows already held are not added twice", () => {
    const m = mergeSteps(have, { from: 2, rows: [row(2), row(3)] });
    expect(m.state.rows.map((r) => r.n)).toEqual([0, 1, 2, 3]);
    expect(mergeSteps(have, { from: 0, rows: [row(0)] }).state).toBe(have);
  });

  test("a gap triggers a fetch and changes nothing", () => {
    const m = mergeSteps(have, { from: 5, rows: [row(5)] });
    expect(m.reload).toBe(true);
    expect(m.state).toBe(have);
  });

  test("a reset triggers a fetch", () => {
    expect(mergeSteps(have, { from: 3, rows: [], reset: true }).reload).toBe(true);
  });

  test("the first rows of an empty list start at 0; a later start is a gap", () => {
    expect(mergeSteps(NO_STEPS, { from: 0, rows: [row(0)] }).state.next).toBe(1);
    expect(mergeSteps(NO_STEPS, { from: 4, rows: [row(4)] }).reload).toBe(true);
  });

  test("only the newest ROWS_MAX rows are kept", () => {
    const big = stepsOf(Array.from({ length: ROWS_MAX + 20 }, (_, n) => row(n)));
    expect(big.rows).toHaveLength(ROWS_MAX);
    expect(big.next).toBe(ROWS_MAX + 20);
  });
});

describe("stills", () => {
  test("only rows with a picture, and they stop at the newest 100", () => {
    const rows = Array.from({ length: STILLS_MAX + 30 }, (_, n) => row(n, { thumb: `t${n}.jpg` }));
    const stills = stillsOf([row(-1), ...rows]);
    expect(stills).toHaveLength(STILLS_MAX);
    expect(stills[0]!.n).toBe(30);
    expect(stills.every((r) => r.thumb)).toBe(true);
  });
});

describe("the feed consumes bstep", () => {
  test("a bstep frame reaches steps listeners with its rows; a malformed one is dropped", async () => {
    const sock = { readyState: 1, onopen: null as null | (() => void), onmessage: null as null | ((e: { data: unknown }) => void), onclose: null, send() {}, close() {} };
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
    await Promise.resolve();
    sock.onopen?.();
    const got: BrowserStepFrame[] = [];
    feed.on("steps", (f) => got.push(f));
    sock.onmessage?.({ data: JSON.stringify({ type: "bstep", id: "s1", from: 0, rows: [row(0)] }) });
    sock.onmessage?.({ data: JSON.stringify({ type: "bstep", id: "s1", from: 1, rows: [], reset: true }) });
    sock.onmessage?.({ data: JSON.stringify({ type: "bstep", id: "s1", from: 2 }) });
    expect(got.map((f) => [f.from, f.rows.length, f.reset ?? false])).toEqual([[0, 1, false], [1, 0, true]]);
    feed.close();
  });
});
