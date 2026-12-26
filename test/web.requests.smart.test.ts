import { describe, expect, test } from "bun:test";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { DAY_MS, mainAction, sectionOf, sentenceOf, smartOrder, stillOf } from "../src/web/lib/requests.smart.ts";

const NOW = Date.UTC(2026, 11, 25, 12);
const HOUR = 3_600_000;
const row = (n: number, over: Partial<RequestRow> = {}): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: `Request ${n}`, label: null, state: "next", status: "todo",
  askedAt: NOW - 30 * DAY_MS, updatedAt: NOW, movedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const moved = (ago: number) => ({ movedAt: NOW - ago });
const tone = (over: Partial<RequestRow>) => {
  const s = stillOf(row(1, over), NOW);
  return s?.kind === "still" ? s.tone : s?.kind;
};

describe("still-time", () => {
  test("neutral under a day, warning from one, danger from three", () => {
    expect([DAY_MS - 1, DAY_MS, 3 * DAY_MS - 1, 3 * DAY_MS].map((ago) => tone(moved(ago)))).toEqual(["neutral", "warning", "warning", "danger"]);
  });
  test("work under way and held rows stay neutral however old; waiting and checking do not", () => {
    for (const state of ["working", "later", "kept"] as const) expect(tone({ state, ...moved(9 * DAY_MS) })).toBe("neutral");
    for (const state of ["waiting", "checking", "stuck"] as const) expect(tone({ state, status: "review", yourCheck: true, ...moved(9 * DAY_MS) })).toBe("danger");
  });
  test("finished with a manager to check it, in review or not: it runs, never to check", () => {
    for (const status of ["in_progress", "review"] as const) {
      const theirs = row(1, { state: "checking", status, ...moved(9 * DAY_MS) });
      expect([sectionOf(theirs, NOW), sentenceOf(theirs, NOW), tone(theirs), mainAction(theirs, NOW)]).toEqual(["running", "reviewing", "neutral", null]);
    }
  });
  test("in review with no manager left: his to check, with Done", () => {
    const his = row(1, { state: "checking", status: "review", yourCheck: true });
    expect([sectionOf(his, NOW), sentenceOf(his, NOW), mainAction(his, NOW)]).toEqual(["check", "checking", "accept"]);
  });
  test("an older host sends no movedAt: nothing is shown, the order counts it as moved at updatedAt", () => {
    const old = row(1, { movedAt: undefined, updatedAt: NOW - 2 * DAY_MS });
    expect(stillOf(old, NOW)).toBeUndefined();
    expect(sectionOf(old, NOW)).toBe("lying");
  });
  test("a closed row tells how long it took", () => {
    expect(stillOf(row(1, { state: "done", askedAt: NOW - 6 * HOUR, closedAt: NOW - HOUR }), NOW)).toEqual({ kind: "took", ms: 5 * HOUR, since: NOW - HOUR });
    expect(stillOf(row(1, { state: "cancelled", closedAt: null }), NOW)).toBeUndefined();
  });
});

describe("sections and order", () => {
  test("open rows nobody works on lie after a day; before that they are up next", () => {
    for (const state of ["next", "received", "paused"] as const) {
      expect(sectionOf(row(1, { state, ...moved(HOUR) }), NOW)).toBe("next");
      expect(sectionOf(row(1, { state, ...moved(DAY_MS) }), NOW)).toBe("lying");
    }
  });
  test("needs you, left lying (stuck first), running, to check, up next, put off (kept last), finished", () => {
    const rows = [
      row(1, { state: "done", status: "done", closedAt: NOW - 2 * HOUR }),
      row(2, { state: "done", status: "done", closedAt: NOW - HOUR }),
      row(3, { state: "kept", status: "backlog" }),
      row(4, { state: "later", status: "backlog", decision: { act: "later", by: "owner", at: NOW, until: NOW + 5 * DAY_MS } }),
      row(5, { state: "later", status: "backlog", decision: { act: "later", by: "owner", at: NOW, until: NOW + DAY_MS } }),
      row(6, { priority: 2, askedAt: NOW - 5 * DAY_MS }),
      row(7, { priority: 0, askedAt: NOW - DAY_MS }),
      row(8, { priority: 2, askedAt: NOW - 9 * DAY_MS }),
      row(9, { state: "checking", status: "review", yourCheck: true, ...moved(2 * DAY_MS) }),
      row(10, { state: "checking", status: "review", yourCheck: true, ...moved(HOUR) }),
      row(11, { state: "working", ...moved(2 * HOUR) }),
      row(12, { state: "working", ...moved(HOUR) }),
      row(13, { ...moved(9 * DAY_MS) }),
      row(14, { state: "stuck", ...moved(HOUR) }),
      row(15, { state: "paused", ...moved(2 * DAY_MS) }),
      row(16, { state: "waiting", ...moved(HOUR) }),
      row(17, { state: "waiting", ...moved(4 * DAY_MS) }),
    ];
    expect(smartOrder(rows, NOW).map((r) => r.id)).toEqual([17, 16, 14, 13, 15, 12, 11, 10, 9, 7, 8, 6, 5, 4, 3, 2, 1]);
  });
});

describe("sentence and main action", () => {
  test("the sentence follows the request's state, whatever its steps say", () => {
    // All steps done while it is still being worked on: it is running, never "finished".
    const contradicting = row(1, { state: "working", done: 3, total: 3, last: { at: NOW, text: "Done: Form", tone: "success", say: { key: "done", what: "Form" } } });
    expect([sectionOf(contradicting, NOW), sentenceOf(contradicting, NOW)]).toEqual(["running", "working"]);
    expect(sentenceOf(row(1, moved(DAY_MS)), NOW)).toBe("still");
    expect(sentenceOf(row(1, moved(HOUR)), NOW)).toBe("turn");
    expect(sentenceOf(row(1, { state: "paused", ...moved(DAY_MS) }), NOW)).toBe("paused");
  });
  test("one obvious move only where there is one", () => {
    const act = (over: Partial<RequestRow>) => mainAction(row(1, over), NOW);
    expect(act({ state: "waiting" })).toBe("answer");
    expect(act({ state: "stuck" })).toBe("continue");
    expect(act(moved(2 * DAY_MS))).toBe("continue");
    expect(act({ state: "later", status: "backlog" })).toBe("continue");
    expect(act({ state: "checking", status: "review", yourCheck: true })).toBe("accept");
    for (const over of [{ state: "working" }, { state: "checking", status: "in_progress" }, moved(HOUR), { state: "done", status: "done" }, { state: "waiting", id: null, status: null }] as Partial<RequestRow>[]) expect(act(over)).toBeNull();
  });
});
