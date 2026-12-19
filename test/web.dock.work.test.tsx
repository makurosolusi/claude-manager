import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { workMeta, workSummary } from "../src/web/components/workspace.dock.work.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const step = (id: string, state: Step["state"]): Step => ({ id, text: `task ${id}`, state });
const board = (steps: Step[] = [], debt: Board["debt"] = []): Board => ({ managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps, debt, card: null });
const data = (over: Partial<DockData> = {}): DockData => ({
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: board(), onOpenBoard: () => {}, ...over,
});
const dock = (docked: boolean, over: Partial<DockData> = {}) => renderToStaticMarkup(createElement(ChatDock, { docked, ...data(over) }));

describe("the Work card", () => {
  test("the Work card never prints raw debt text, ids or key=value dumps", () => {
    const raw = "[verify r-a0ffe33c · researcher/opus · track new · key=1 claims 0/0 verified]";
    const out = dock(true, { board: board([step("T-1", "doing")], [{ kind: "unverified", text: raw, ref: "r-a0ffe33c" }]) });
    for (const bad of ["[verify", "r-a0ffe33c", "key=", "claims 0/0"]) expect(out).not.toContain(bad);
    expect(out).toContain(">Unverified<");
    expect(out).toContain("Open board");
  });
});

describe("no ids for the owner", () => {
  const steps = [{ ...step("T-12", "doing"), text: "T-12 Add login" }, { ...step("T-13", "next"), text: "Write docs" }];
  const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }];
  test("neither the board nor the dock's Work card prints T-n, report ids or the verify command", () => {
    const b = { ...board(steps, debt), now: [{ kind: "worker" as const, who: "coder", task: "T-12 Add login", last: "Edit", stalled: false }] };
    const full = renderToStaticMarkup(createElement(WorkBoard, { board: b, loading: false, error: null, onClose: () => {} }));
    // Visible text only: a task link's href may carry the id.
    for (const out of [full, dock(true, { board: b })].map((h) => h.replace(/<[^>]*>/g, " "))) {
      expect(out).not.toMatch(/T-\d/);
      expect(out).not.toContain("verify show");
      expect(out).not.toContain("r-a0ffe33c");
      expect(out).toContain("Add login");
    }
  });
  test("debt chips use the short label, with a single debt's plain words in the tooltip", () => {
    const out = dock(true, { board: board([], debt) });
    expect(out).toContain("Not released");
    expect(out).toContain('title="177 unreleased changes"');
    const many = dock(true, { board: board([], [{ kind: "todo", text: "a" }, { kind: "todo", text: "b" }]) });
    expect(many).toContain("TODO left 2");
  });
});

describe("work summary", () => {
  const steps = [step("T-1", "next"), step("T-2", "done"), step("T-3", "blocked"), step("T-4", "doing"), step("T-5", "next"), step("T-6", "next")];
  test("counts by state and shows the first 3 open tasks in board order, never re-sorted by state", () => {
    const w = workSummary(board(steps));
    expect([w.doing, w.next, w.blocked]).toEqual([1, 3, 1]);
    expect(w.top.map((s) => s.id)).toEqual(["T-1", "T-3", "T-4"]);
    const later = workSummary(board(steps.map((s) => (s.id === "T-1" ? { ...s, state: "doing" as const } : s))));
    expect(later.top.map((s) => s.id)).toEqual(["T-1", "T-3", "T-4"]); // a state change keeps the row in place
    expect(workMeta(board(steps))).toBe("1 doing · 3 next · 1 blocked");
    expect(workMeta(board([step("T-7", "doing"), step("T-8", "review"), step("T-9", "review")]))).toBe("1 doing · 2 in review"); // reported work is not "doing"
    expect(workMeta(board())).toBe("No open tasks");
    expect(workMeta(null)).toBe("");
  });
  test("debt is counted per kind", () => {
    const w = workSummary(board([], [{ kind: "todo", text: "a" }, { kind: "todo", text: "b" }, { kind: "question", text: "c" }]));
    expect(w.debt.map((d) => [d.kind, d.n, d.label])).toEqual([["todo", 2, "TODO left 2"], ["question", 1, "Waits on you"]]);
  });
});
