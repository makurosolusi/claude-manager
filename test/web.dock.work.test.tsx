import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { endedLine, WorkBody, workMeta, workSummary } from "../src/web/components/workspace.dock.work.tsx";
import { doneRows, loadWorkTab, saveWorkTab, WORK_TAB_KEY } from "../src/web/components/workspace.dock.work.tabs.ts";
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
const g = globalThis as unknown as { localStorage?: unknown };
const saved = g.localStorage;
afterEach(() => { g.localStorage = saved; });
/** An in-memory localStorage holding `init`. */
const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  return m;
};

describe("the Work widget", () => {
  test("a 200-character title wraps to 2 lines with the full title on hover, and every text row may shrink", () => {
    const long = "Worker governor and time limits ".repeat(7).slice(0, 200);
    const out = work(board([step("T-1", "review", { text: long, owner: "coder" })]));
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/title="Worker[^"]*" class="[^"]*line-clamp-2[^"]*min-w-0/);
    expect(out).not.toContain("truncate\" title=\"Worker"); // the title wraps, it is not cut to one line
    for (const li of out.match(/<li class="[^"]*"/g) ?? []) expect(li).toContain("min-w-0");
  });
  test("review and blocked tasks need the owner, in plain words, on the To do tab", () => {
    const out = text(work(board([step("T-1", "review", { owner: "coder" }), step("T-2", "review"), step("T-3", "blocked", { why: "needs the API key" })])));
    expect(out).toContain("To do 3");
    expect(out).toContain("Coder finished. Check it.");
    expect(out).toContain("Item 2 Finished. Check it."); // no owner
    expect(out).toContain("Stuck: needs the API key");
    expect(text(work(board([step("T-4", "blocked")])))).toContain("Item 4 Stuck. Open to see why.");
  });
  test("a finished task the ticker flagged as not closed says why instead of Check it (T-920)", () => {
    const out = text(work(board([step("T-1", "review", { owner: "coder", why: "Not closed: merge not detected" }), step("T-2", "review", { why: "partial" })])));
    expect(out).toContain("Coder finished. Not closed: merge not detected.");
    expect(out).toContain("Item 2 Finished. Check it.");
  });
  test("review comes before blocked, then questions", () => {
    const w = workSummary(board([step("T-1", "blocked"), step("T-2", "review")], [{ kind: "question", text: "waits on you: Bash" }]));
    expect(w.needs.map((n) => n.step?.id ?? n.reason)).toEqual(["T-2", "T-1", "Waiting for your answer: Bash"]);
    expect(w.needs.map((n) => n.tone)).toEqual(["warning", "danger", "warning"]);
  });
  test("7 review tasks show 5 rows and Show more (2 left)", () => {
    const out = work(board(Array.from({ length: 7 }, (_, i) => step(`T-${i + 1}`, "review"))));
    expect(text(out)).toContain("To do 7");
    expect(out.match(/<a href/g)?.length).toBe(5 + 1); // 5 rows + "See all work"
    expect(out).toContain("Show more (2 left)</button>");
    expect(work(board([step("T-1", "review")]))).not.toContain("Show more");
  });
  test("To do lists what needs the owner first, then what waits; the other tabs' rows stay hidden", () => {
    const out = text(work(board([step("T-1", "next", { owner: "tester" }), step("T-2", "doing"), step("T-3", "review", { owner: "coder" }), step("T-4", "next")])));
    expect(out.indexOf("Item 3 Coder finished. Check it.")).toBeLessThan(out.indexOf("Item 1 Up next for Tester"));
    expect(out).toContain("Item 4 Up next");
    expect(out).not.toContain("Item 2");
    expect(out).toContain("To do 3 Now 1 Done");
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
    const todo = work(board([step("T-1", "done")]));
    expect(text(todo)).toContain("All clear Nothing is waiting on you and nothing is queued.");
    expect(todo).toMatch(/<a href="[^"]*view=tasks[^"]*"[^>]*>Open Tasks<\/a>/);
    expect(text(work(board([step("T-1", "next")])))).not.toContain("All clear");
    store({ [WORK_TAB_KEY]: "doing" });
    expect(text(work(board()))).toContain("Nothing in progress A task shows here while someone works on it.");
    store({ [WORK_TAB_KEY]: "done" });
    expect(text(work(board()))).toContain("Nothing finished yet Finished and cancelled tasks show here, newest first.");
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

describe("the Work widget's tabs", () => {
  test("a tablist with To do selected by default; the panel is labelled by its tab and tabs are touch height", () => {
    const out = work(board([step("T-1", "review")]));
    expect(out).toContain('role="tablist" aria-label="Work"');
    expect(out).toMatch(/id="dock-work-tab-todo"[^>]*role="tab" aria-selected="true"/);
    expect(out).toMatch(/id="dock-work-tab-done"[^>]*aria-selected="false"[^>]*tabindex="-1"/);
    expect(out).toContain('role="tabpanel" id="dock-work-panel-todo" aria-labelledby="dock-work-tab-todo"');
    expect(out).toMatch(/role="tab"[^>]*class="[^"]*h-touch/);
  });
  test("the chosen tab is remembered per browser; junk or blocked storage falls back to To do", () => {
    const m = store();
    saveWorkTab("done");
    expect(m.get(WORK_TAB_KEY)).toBe("done");
    expect(loadWorkTab()).toBe("done");
    store({ [WORK_TAB_KEY]: "junk" });
    expect(loadWorkTab()).toBe("todo");
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(loadWorkTab()).toBe("todo");
    expect(() => saveWorkTab("doing")).not.toThrow();
  });
  test("In progress: who is on it with a live dot, capped at 5 with Show more", () => {
    store({ [WORK_TAB_KEY]: "doing" });
    const out = work(board([step("T-1", "doing", { owner: "coder" }), ...Array.from({ length: 6 }, (_, i) => step(`T-${i + 2}`, "doing")), step("T-9", "review")]));
    expect(out).toMatch(/id="dock-work-tab-doing"[^>]*aria-selected="true"/);
    expect(out.match(/<span class="sr-only">In progress<\/span>/g)?.length).toBe(5);
    expect(text(out)).toContain("Coder is working on it");
    expect(text(out)).toContain("Someone is working on it");
    expect(out).toContain("Show more (2 left)");
    expect(text(out)).not.toContain("Item 9");
  });
  test("Done: newest first with when each ended; before the list loads, the board's done tasks show", () => {
    const rows = doneRows([
      { id: 1, title: "Old", status: "done", doneAt: 1_000, updatedAt: 1_000 },
      { id: 2, title: "Dropped", status: "cancelled", doneAt: null, updatedAt: 5_000 },
      { id: 3, title: "New", status: "done", doneAt: 9_000, updatedAt: 9_000 },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["T-3", "T-2", "T-1"]);
    expect(rows[1]).toEqual({ id: "T-2", title: "Dropped", cancelled: true, at: 5_000 });
    const H = 3_600_000;
    expect(endedLine({ cancelled: false, at: 0 }, 3 * H)).toBe("Done 3h ago");
    expect(endedLine({ cancelled: true, at: 0 }, 2 * 24 * H)).toBe("Cancelled 2d ago");
    expect(endedLine({ cancelled: false, at: null }, H)).toBe("Done");
    store({ [WORK_TAB_KEY]: "done" });
    const out = text(work(board([step("T-1", "done"), step("T-2", "review")])));
    expect(out).toContain("Done 1");
    expect(out).toContain("Item 1 Done");
    expect(out).not.toContain("Item 2");
  });
});

describe("no ids for the owner", () => {
  const steps = [{ ...step("T-12", "doing"), text: "T-12 Add login" }, { ...step("T-13", "review"), text: "T-13 Write docs" }];
  const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }];
  test("neither the board nor the dock's Work widget prints T-n, report ids or the verify command", () => {
    const b = { ...board(steps, debt), now: [{ kind: "worker" as const, who: "coder", task: "T-12 Add login", last: "Edit", stalled: false }] };
    const full = renderToStaticMarkup(createElement(WorkBoard, { board: b, loading: false, error: null, onClose: () => {} }));
    const todoTab = dock(true, { board: b });
    store({ [WORK_TAB_KEY]: "doing" });
    for (const out of [full, todoTab + dock(true, { board: b })].map(text)) {
      expect(out).not.toMatch(/T-\d/);
      expect(out).not.toContain("verify show");
      expect(out).not.toContain("r-a0ffe33c");
      expect(out).toContain("Add login");
      expect(out).toContain("Write docs");
    }
  });
});

describe("widget order and titles", () => {
  test("what needs the owner first, then what runs, what comes next, people, and the rest", () => {
    expect([...DOCK_CARD_IDS]).toEqual(["work", "nextup", "now", "coming", "people", "browser", "files", "notes", "telegram", "learning"]);
    expect(DOCK_CARD_TITLES.session).toBe("This chat");
    expect(DOCK_CARD_TITLES.files).toBe("Images");
  });
  test("the dock renders Work above Working now, with the titles from the registry", () => {
    const run = { speaker, live: true, mood: "planning" as const, label: "Planning…", bots: [], shells: [], shellInfos: [] };
    const out = dock(true, { run, board: board([{ id: "T-1", text: "Pay", state: "review" }]) });
    expect(out.indexOf('id="dock-work"')).toBeGreaterThan(-1);
    expect(out.indexOf('id="dock-work"')).toBeLessThan(out.indexOf('id="dock-now"'));
    expect(out).toContain(">Working now<");
  });
  test("a task only in progress is Working now's news while somebody works, and Work's when nobody does", () => {
    const doing = board([{ id: "T-1", text: "Pay", state: "doing" }]);
    const run = { speaker, live: true, mood: "planning" as const, label: "Planning…", bots: [], shells: [], shellInfos: [] };
    expect(dock(true, { run, board: doing })).not.toContain('id="dock-work"');
    expect(dock(true, { board: doing })).toContain('id="dock-work"');
  });
});
