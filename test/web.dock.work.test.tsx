import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { WorkBody, workMeta, workSummary } from "../src/web/components/workspace.dock.work.tsx";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const step = (id: string, state: Step["state"], over: Partial<Step> = {}): Step => ({ id, text: `Item ${id.slice(2)}`, state, ...over });
const board = (steps: Step[] = [], debt: Board["debt"] = []): Board => ({ managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps, debt, card: null });
const data = (over: Partial<DockData> = {}): DockData => ({
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: board(), onOpenBoard: () => {}, ...over,
});
const dock = (docked: boolean, over: Partial<DockData> = {}) => renderToStaticMarkup(createElement(ChatDock, { docked, ...data(over) }));
const work = (b: Board | null) => renderToStaticMarkup(createElement(WorkBody, { board: b, onOpenBoard: () => {} }));
/** Visible text only: tags (and the href that may carry a task id) dropped. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the Work widget", () => {
  test("a 200-character title wraps to 2 lines with the full title on hover, and every text row may shrink", () => {
    const long = "Worker governor and time limits ".repeat(7).slice(0, 200);
    const out = work(board([step("T-1", "review", { text: long, owner: "coder" })]));
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/title="Worker[^"]*" class="[^"]*line-clamp-2[^"]*min-w-0/);
    expect(out).not.toContain("truncate\" title=\"Worker"); // the title wraps, it is not cut to one line
    for (const li of out.match(/<li class="[^"]*"/g) ?? []) expect(li).toContain("min-w-0");
  });
  test("review and blocked tasks need the owner, in plain words", () => {
    const out = text(work(board([step("T-1", "review", { owner: "coder" }), step("T-2", "review"), step("T-3", "blocked", { why: "needs the API key" })])));
    expect(out).toContain("Needs you");
    expect(out).toContain("Coder finished. Check it.");
    expect(out).toContain("Item 2 Finished. Check it."); // no owner
    expect(out).toContain("Stuck: needs the API key");
    expect(text(work(board([step("T-4", "blocked")])))).toContain("Item 4 Stuck. Open to see why.");
  });
  test("review comes before blocked, then questions", () => {
    const w = workSummary(board([step("T-1", "blocked"), step("T-2", "review")], [{ kind: "question", text: "waits on you: Bash" }]));
    expect(w.needs.map((n) => n.step?.id ?? n.reason)).toEqual(["T-2", "T-1", "Waiting for your answer: Bash"]);
    expect(w.needs.map((n) => n.tone)).toEqual(["warning", "danger", "warning"]);
  });
  test("5 review tasks show 3 rows, Needs you (5) and Show more (2 left)", () => {
    const out = work(board(Array.from({ length: 5 }, (_, i) => step(`T-${i + 1}`, "review"))));
    expect(out).toContain("Needs you (5)");
    expect(out.match(/<a href/g)?.length).toBe(3);
    expect(out).toContain("Show more (2 left)</button>");
  });
  test("in-progress rows carry a live dot and their own Show more; a short list has no Show more", () => {
    const out = work(board([step("T-1", "doing"), step("T-2", "doing"), step("T-3", "doing")]));
    expect(out.match(/<span class="sr-only">In progress<\/span>/g)?.length).toBe(2);
    expect(out).toContain("Show more (1 left)");
    expect(work(board([step("T-1", "review")]))).not.toContain("Show more");
  });
  test("the heading count shows only when rows are hidden; in progress lists 2 and Up next is a count", () => {
    const out = text(work(board([step("T-1", "review"), step("T-2", "doing", { owner: "coder" }), step("T-3", "doing"), step("T-4", "doing"), step("T-5", "next"), step("T-6", "next")])));
    expect(out).toContain("Needs you ");
    expect(out).not.toContain("Needs you (");
    expect(out).toContain("In progress (3)");
    expect(out).toContain("Coder is working on it");
    expect(out).toContain("Someone is working on it");
    expect(out).not.toContain("Item 4");
    expect(out).toContain("Up next: 2 tasks");
    expect(text(work(board([step("T-1", "next")])))).toContain("Up next: 1 task");
  });
  test("zero counts are never printed and the internal words are gone", () => {
    for (const b of [board(), board([step("T-1", "next")]), board([step("T-1", "doing")]), board([step("T-1", "review")])]) {
      const out = text(work(b));
      expect(out).not.toMatch(/>0|\b0\b/);
      expect(out).not.toMatch(/\b(Doing|Next|Review|Blocked)\b/);
      expect(out).not.toMatch(/T-\d/);
      expect(workMeta(b)).not.toMatch(/\b0\b/);
    }
  });
  test("cleanup items stay on the full board, never in the widget", () => {
    const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }, { kind: "todo", text: "a" }, { kind: "skipped", text: "b" }, { kind: "unpushed", text: "c" }];
    const out = text(dock(true, { board: board([step("T-1", "doing")], debt) }));
    for (const bad of ["Not released", "Unverified", "TODO left", "Not checked yet", "Not in a release yet", "177 unreleased", "r-a0ffe33c", "[verify"]) expect(out).not.toContain(bad);
    expect(out).toContain("See all work");
    expect(out).not.toContain("Open board");
  });
  test("empty states", () => {
    expect(text(work(null))).toContain("No tasks yet They appear when this manager plans work.");
    expect(text(work(board([step("T-1", "done")])))).toContain("All clear Nothing needs you. No work in progress.");
    expect(text(work(board([step("T-1", "next")])))).not.toContain("Nothing needs you");
  });
  test("the summary line while closed", () => {
    expect(workMeta(null)).toBe("");
    expect(workMeta(board())).toBe("All clear");
    expect(workMeta(board([step("T-1", "done")]))).toBe("All clear");
    expect(workMeta(board([step("T-1", "review"), step("T-2", "blocked"), step("T-3", "doing")]))).toBe("2 need you · 1 in progress");
    expect(workMeta(board([step("T-1", "review")]))).toBe("1 needs you");
    expect(workMeta(board([step("T-1", "doing"), step("T-2", "next")]))).toBe("1 in progress · 1 up next");
  });
});

describe("no ids for the owner", () => {
  const steps = [{ ...step("T-12", "doing"), text: "T-12 Add login" }, { ...step("T-13", "review"), text: "T-13 Write docs" }];
  const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }];
  test("neither the board nor the dock's Work widget prints T-n, report ids or the verify command", () => {
    const b = { ...board(steps, debt), now: [{ kind: "worker" as const, who: "coder", task: "T-12 Add login", last: "Edit", stalled: false }] };
    const full = renderToStaticMarkup(createElement(WorkBoard, { board: b, loading: false, error: null, onClose: () => {} }));
    for (const out of [full, dock(true, { board: b })].map(text)) {
      expect(out).not.toMatch(/T-\d/);
      expect(out).not.toContain("verify show");
      expect(out).not.toContain("r-a0ffe33c");
      expect(out).toContain("Add login");
      expect(out).toContain("Write docs");
    }
  });
});

describe("widget order and titles", () => {
  test("Work comes first; reference widgets follow, and the rare ones last", () => {
    expect([...DOCK_CARD_IDS]).toEqual(["work", "reminders", "running", "browser", "team", "session", "files", "notes", "jobs", "learning", "threads", "telegram", "contacts"]);
    expect(DOCK_CARD_TITLES.session).toBe("This chat");
    expect(DOCK_CARD_TITLES.files).toBe("Images");
  });
  test("the dock renders Work first and the titles from the registry", () => {
    const out = dock(true, { files: { managerId: "m1", refresh: 0 } });
    expect(out.indexOf('id="dock-work"')).toBeLessThan(out.indexOf('id="dock-running"'));
    expect(out).toContain(">This chat<");
    expect(out).toContain(">Images<");
    expect(out).not.toContain(">Session<");
  });
});
