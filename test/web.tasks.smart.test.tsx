import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Step } from "../src/board/board.types.ts";
import type { Notice } from "../src/web/components/requests.actions.tsx";
import { moveTask } from "../src/web/components/workspace.dock.work.tsx";
import { TaskRow } from "../src/web/components/workspace.dock.work.row.tsx";
import { taskMove, taskOrder, type TaskItem } from "../src/web/lib/tasks.smart.ts";

// test-only fixtures
const DAY = 86_400_000;
const NOW = 100 * DAY;
const step = (id: string, state: Step["state"], over: Partial<Step> = {}): Step => ({ id, text: `Item ${id}`, state, ...over });
const row = (item: TaskItem) => renderToStaticMarkup(createElement(TaskRow, { item, now: NOW, his: false, onAsk: () => {}, onMove: () => {}, onReopen: () => {} }));
const buttons = (html: string) => [...html.matchAll(/<button data-slot="button"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]);

describe("the order of the Tasks card", () => {
  test("stuck longest first, to check newest first, next as the board has it, done last ended first", () => {
    const items: TaskItem[] = [
      { step: step("T-1", "done"), endedAt: 1 }, { step: step("T-2", "done"), endedAt: 9 },
      { step: step("T-3", "next") }, { step: step("T-4", "next") },
      { step: step("T-5", "review", { movedAt: 1 }) }, { step: step("T-6", "review", { movedAt: 9 }) },
      { step: step("T-7", "blocked", { movedAt: 9 }) }, { step: step("T-8", "blocked", { movedAt: 1 }) },
      { step: step("T-9", "doing") },
    ];
    expect(taskOrder(items).map((i) => i.step.id)).toEqual(["T-8", "T-7", "T-6", "T-5", "T-9", "T-3", "T-4", "T-2", "T-1"]);
  });
});

describe("one main action per state", () => {
  test("stuck continues, to check is accepted, the others have none", () => {
    expect(buttons(row({ step: step("T-1", "blocked") }))).toEqual(["Continue"]);
    expect(buttons(row({ step: step("T-1", "review") }))).toEqual(["Done"]);
    for (const state of ["doing", "next", "done"] as const) expect(buttons(row({ step: step("T-1", state) }))).toEqual([]);
    expect(taskMove(step("R-x", "blocked"))).toBeNull();
  });
  test("how old it is: when it was made, and how long it has lain", () => {
    const html = row({ step: step("T-1", "blocked", { createdAt: NOW - 5 * DAY, movedAt: NOW - 3 * DAY }) });
    expect(html).toMatch(/>Made [^<]*5 days ago</);
    expect(html).toContain("No movement for 3 days");
    expect(row({ step: step("T-1", "next") })).not.toContain("Made ");
  });
  test("never moved since it was made: the age is said once, by the Made line", () => {
    const made = NOW - 36 * 60_000;
    const html = row({ step: step("T-1", "next", { createdAt: made, movedAt: made, from: { kind: "manager" } }) });
    expect(html).toContain("Made by the manager");
    expect(html).toContain(">Made 36 min ago<");
    expect(html).not.toContain("No movement for");
    expect(html.match(/36 min/g)).toHaveLength(1);
    expect(html).not.toContain('title="Up next"');
  });
  test("moved since it was made: both ages stand", () => {
    const now = new Date(2026, 11, 27, 12, 0).getTime();
    const html = renderToStaticMarkup(createElement(TaskRow, { item: { step: step("T-1", "doing", { createdAt: now - DAY, movedAt: now - 10 * 60_000 }) }, now, his: false }));
    expect(html).toContain(">10 min<");
    expect(html).toMatch(/>Made yesterday [^<]+</);
  });
});

describe("moving a task", () => {
  const realFetch = globalThis.fetch;
  const realWarn = console.warn;
  afterEach(() => { globalThis.fetch = realFetch; console.warn = realWarn; });
  const answer = (status: number) => {
    const bodies: string[] = [];
    // Only the status writes are kept; the write client may read its session first.
    globalThis.fetch = (async (_: unknown, init?: RequestInit) => { if (init?.body) bodies.push(String(init.body)); return Response.json({}, { status: init?.body ? status : 200 }); }) as unknown as typeof fetch;
    return bodies;
  };

  test("says so and undoes back to the status it had", async () => {
    const bodies = answer(200);
    const told: Notice[] = [];
    expect(await moveTask(7, "review", "done", "Marked done.", (n) => told.push(n), () => {})).toBeTrue();
    told[0]!.undo!();
    await new Promise((r) => setTimeout(r, 0));
    expect(told).toHaveLength(2);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain("done");
    expect(JSON.parse(bodies[0]!)).toEqual({ status: "done", from: "review" });
    // Marked as his Undo, so the host brings back the reason and the time too.
    expect(JSON.parse(bodies[1]!)).toEqual({ status: "review", from: "done", undo: true });
  });
  test("a task that moved meanwhile is said, not overwritten", async () => {
    answer(409);
    const warned: string[] = [];
    console.warn = (m: string) => void warned.push(m);
    const told: Notice[] = [];
    let settled = 0;
    expect(await moveTask(7, "review", "done", "Marked done.", (n) => told.push(n), () => settled++)).toBeFalse();
    expect(told.map((n) => n.tone)).toEqual(["danger"]);
    expect(told[0]!.undo).toBeUndefined();
    expect(settled).toBe(1);
    expect(warned[0]).toContain("T-7");
  });
});
