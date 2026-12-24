import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Card, Step } from "../src/board/board.types.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { WorkCard } from "../src/web/components/work.card.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { endedLine, WorkBody, workMeta, workSummary } from "../src/web/components/workspace.dock.work.tsx";
import { doneRows, loadWorkPart, saveWorkPart, WORK_TAB_KEY, type WorkPart } from "../src/web/components/workspace.dock.work.tabs.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";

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
/** Visible text only: tags (and the href that may carry a task id) dropped. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const g = globalThis as unknown as { localStorage?: unknown };
const saved = g.localStorage;
let stop = () => {};
afterEach(() => { g.localStorage = saved; stop(); stop = () => {}; });
/** An in-memory localStorage holding `init`. */
const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  return m;
};
/** The Work widget with `part` open. */
const work = (b: Board | null, part?: WorkPart) => { store(part ? { [WORK_TAB_KEY]: part } : {}); return renderToStaticMarkup(createElement(WorkBody, { board: b, onOpenBoard: () => {} })); };

describe("the Work widget is the team's queue", () => {
  test("one line, then its parts; the first with rows is open from the start", () => {
    const out = work(board([step("T-1", "next"), step("T-2", "next"), step("T-3", "review"), step("T-4", "blocked"), step("T-5", "doing"), step("T-6", "done")]));
    expect(text(out)).toStartWith("4 waiting for the team · 1 in progress 2 next 1 to check 1 stuck 1 now Done Item 1 Up next Item 2 Up next");
    expect(out.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(out.match(/aria-expanded="false"/g)).toHaveLength(4);
    expect(text(work(board([step("T-3", "review")])))).toContain("Item 3 Finished.");
  });
  test("a choice made before still wins: another part, or all closed", () => {
    const b = board([step("T-1", "next"), step("T-4", "blocked")]);
    expect(text(work(b, "stuck"))).not.toContain("Item 1");
    store({ [WORK_TAB_KEY]: "" });
    expect(renderToStaticMarkup(createElement(WorkBody, { board: b }))).not.toContain("<li");
  });
  test("what is parked on the owner is not the team's: the Needs you card has it", () => {
    const w = workSummary(board([step("T-1", "next", { parked: true }), step("T-2", "blocked", { parked: true }), step("T-3", "next")]));
    expect([w.next.map((s) => s.id), w.stuck, w.waiting]).toEqual([["T-3"], [], 1]);
  });
  test("a question in the debt is no row and no number here", () => {
    const out = text(work(board([step("T-1", "next")], [{ kind: "question", text: "waits on you: Bash" }]), "next"));
    expect(out).toStartWith("1 waiting for the team 1 next Done");
    expect(out).not.toContain("Bash");
  });
  test("the next ones say for whom, the stuck ones why", () => {
    expect(text(work(board([step("T-1", "next", { owner: "tester" }), step("T-2", "next")]), "next"))).toContain("Item 1 Up next for Tester Item 2 Up next");
    const stuck = text(work(board([step("T-3", "blocked", { why: "needs the API key" }), step("T-4", "blocked")]), "stuck"));
    expect(stuck).toContain("Item 3 Stuck: needs the API key");
    expect(stuck).toContain("Item 4 Stuck. Open to see why.");
  });
  test("a finished task is the manager's to check, and his only while it is in the Needs you list", async () => {
    const b = board([step("T-1", "review", { owner: "coder" }), step("T-2", "review"), step("T-3", "review", { why: "Not closed: merge not detected" })]);
    const before = text(work(b, "check"));
    expect(before).toContain("Item 1 Coder finished. The manager checks it.");
    expect(before).toContain("Item 3 Finished. Not closed yet: the change is not in the main version yet.");
    expect(before).not.toContain("Check it.");
    const view = { at: 1, count: 1, later: 0, partial: [], closed: [], items: [{ key: "finished:2:9", keys: ["finished:2:9"], kind: "finished", title: "x", at: 1, managerId: "m1", taskId: 2, tone: "warning", canSnooze: true }] } as NeedsView;
    stop = subscribeNeeds({ you: "x", on: () => () => {} } as unknown as ManagersSocket, () => {}, { fetch: async () => view, readOnly: () => false, doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear() {} } });
    await new Promise((r) => setImmediate(r));
    const after = text(work(b, "check"));
    expect(after).toContain("Item 2 Finished. See if the result is what you asked for.");
    expect(after.match(/See if the result/g)).toHaveLength(1);
    expect(work(b, "check")).toMatch(/href="[^"]*task=T-2[^"]*"/);
  });
  test("a stop by the watchdog is said in plain words", () => {
    const out = work(board([step("T-3", "blocked", { why: "stopped by the watchdog" })]), "stuck");
    expect(text(out)).toContain("Stuck: The app stopped the helper, which hung or was cut off");
    expect(out).not.toContain("watchdog");
  });
  test("a 200-character title wraps to 2 lines with the full title on hover, and every text row may shrink", () => {
    const long = "Worker governor and time limits ".repeat(7).slice(0, 200);
    const out = work(board([step("T-1", "review", { text: long, owner: "coder" })]), "check");
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/title="Worker[^"]*" class="[^"]*line-clamp-2[^"]*min-w-0/);
    for (const li of out.match(/<li class="[^"]*"/g) ?? []) expect(li).toContain("min-w-0");
  });
  test("7 tasks show 5 rows and Show more (2 left)", () => {
    const out = work(board(Array.from({ length: 7 }, (_, i) => step(`T-${i + 1}`, "review"))), "check");
    expect(out.match(/<a href/g)?.length).toBe(5 + 1); // 5 rows + "See all work"
    expect(out).toContain("Show more (2 left)</button>");
    expect(work(board([step("T-1", "review")]), "check")).not.toContain("Show more");
  });
  test("in progress: who is on it with a live dot", () => {
    const out = work(board([step("T-1", "doing", { owner: "coder" }), step("T-2", "doing"), step("T-9", "review")]), "doing");
    expect(out.match(/<span class="sr-only">In progress<\/span>/g)?.length).toBe(2);
    expect(text(out)).toContain("Coder is working on it");
    expect(text(out)).toContain("Someone is working on it");
    expect(text(out)).not.toContain("Item 9");
  });
  test("cleanup items stay on the full board, and zero counts and task ids are never printed", () => {
    const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }, { kind: "todo", text: "a" }];
    const out = text(dock(true, { board: board([step("T-1", "doing")], debt) }));
    for (const bad of ["Not released", "Unverified", "TODO left", "177 unreleased", "r-a0ffe33c", "[verify"]) expect(out).not.toContain(bad);
    for (const b of [board(), board([step("T-1", "next")]), board([step("T-1", "doing")])]) for (const s of [text(work(b, "next")), workMeta(b)]) expect(s).not.toMatch(/\b0\b|T-\d/);
  });
  test("it never says All clear: that is the Needs you list's to say", () => {
    expect(text(work(null))).toBe("No tasks yet. They appear when this manager plans work.");
    expect(text(work(board()))).toBe("Nothing queued Done");
    expect(workMeta(null)).toBe("");
    expect(workMeta(board([step("T-1", "done")]))).toBe("Nothing queued");
    expect(workMeta(board([step("T-1", "review"), step("T-2", "blocked"), step("T-3", "doing")]))).toBe("2 waiting for the team · 1 in progress");
  });
});

describe("asking about a task", () => {
  const onAsk = () => {};
  const asked = (b: Board, part: WorkPart, ask?: () => void) => { store({ [WORK_TAB_KEY]: part }); return renderToStaticMarkup(createElement(WorkBody, { board: b, onAsk: ask })); };
  test("every part's rows have Ask beside the link, named after the task", () => {
    const b = board([step("T-1", "next"), step("T-2", "review"), step("T-3", "blocked"), step("T-4", "doing"), step("T-5", "done")]);
    (["next", "check", "stuck", "doing", "done"] as const).forEach((part, i) => {
      const out = asked(b, part, onAsk);
      expect(out).toMatch(new RegExp(`</a><button [^>]*aria-label="Ask about: Item ${i + 1}"[^>]*>Ask</button></li>`));
    });
  });
  test("a bare number works; no task number or no way to ask: no button", () => {
    expect(asked(board([step("12", "next", { text: "Pay" })]), "next", onAsk)).toContain('aria-label="Ask about: Pay"');
    expect(asked(board([step("R-x", "next")]), "next", onAsk)).not.toContain(">Ask</button>");
    expect(asked(board([step("T-1", "next")]), "next")).not.toContain(">Ask</button>");
  });
  test("a topic name that only repeats the title's start is a dot; another name is shown", () => {
    const topics: Board["topics"] = [{ id: 1, name: "Make the login", hue: 0, steps: [], runs: [] }, { id: 2, name: "Footer", hue: 1, steps: [], runs: [] }];
    const out = asked({ ...board([step("T-1", "next", { text: "Make the login page work" }), step("T-2", "next", { text: "Fix links" })]), topics }, "next");
    expect(out).toContain('<span class="sr-only"><span class="sr-only">About: </span>Make the login</span>');
    expect(out).toContain('<span class="min-w-0 truncate"><span class="sr-only">About: </span>Footer</span>');
  });
});

describe("the open part and what is done", () => {
  test("the opened part is remembered per browser, closed too; an older tab or blocked storage is no choice", () => {
    const m = store();
    saveWorkPart("done");
    expect(m.get(WORK_TAB_KEY)).toBe("done");
    expect(loadWorkPart()).toBe("done");
    saveWorkPart(null);
    expect(loadWorkPart()).toBeNull();
    store({ [WORK_TAB_KEY]: "todo" });
    expect(loadWorkPart()).toBeUndefined();
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(loadWorkPart()).toBeUndefined();
    expect(() => saveWorkPart("doing")).not.toThrow();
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
    expect(text(work(board([step("T-1", "done"), step("T-2", "review")]), "done"))).toContain("Item 1 Done");
    expect(text(work(board(), "done"))).toContain("Nothing finished yet.");
  });
});

describe("the closing card", () => {
  const card = (over: Partial<Card> = {}): Card => ({ at: "2026-12-14T10:00:00Z", state: "open", done: [], debt: [], next: ["Build it"], open: 24, ...over });
  const html = (c: Card) => text(renderToStaticMarkup(createElement(WorkCard, { card: c })));
  const steps = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `T-${from + i}`, text: `T-${from + i} Task ${from + i}` }));
  test("Still open: 24 is split into what is next, to check and stuck, each opening its list", () => {
    expect(html(card({ openBy: { next: steps(7), check: steps(12, 10), stuck: steps(2, 30) } }))).toBe("21 waiting for the team 7 next 12 to check 2 stuck");
    expect(html(card({ openBy: { next: steps(1), check: [], stuck: [] } }))).toBe("1 waiting for the team 1 next");
  });
  test("a card of an older host, or with only running work, keeps the number it has", () => {
    expect(html(card())).toBe("Still open: 24 Next Build it");
    expect(html(card({ open: 1, next: [], openBy: { next: [], check: [], stuck: [] } }))).toBe("Still open: 1");
  });
});

describe("no ids for the owner", () => {
  const steps = [{ ...step("T-12", "doing"), text: "T-12 Add login" }, { ...step("T-13", "review"), text: "T-13 Write docs" }];
  const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }];
  test("neither the board nor the dock's Work widget prints T-n, report ids or the verify command", () => {
    const b = { ...board(steps, debt), now: [{ kind: "worker" as const, who: "coder", task: "T-12 Add login", last: "Edit", stalled: false }] };
    const full = renderToStaticMarkup(createElement(WorkBoard, { board: b, loading: false, error: null, onClose: () => {} }));
    for (const out of [full, work(b, "doing") + work(b, "check")].map(text)) {
      expect(out).not.toMatch(/T-\d/);
      expect(out).not.toContain("verify show");
      expect(out).not.toContain("r-a0ffe33c");
      expect(out).toContain("Add login");
      expect(out).toContain("Write docs");
    }
  });
});

describe("widget order and titles", () => {
  test("what waits on the owner first, what happened while he was away, then the queue, what runs, what comes next, people, and the rest", () => {
    expect([...DOCK_CARD_IDS]).toEqual(["video", "needs","since", "work", "requests", "now", "coming", "people", "browser", "files", "notes", "telegram", "learning"]);
    expect(orderCards(["now", "work", "coming"]).slice(2, 7)).toEqual(["since", "now", "work", "requests", "coming"]);
    expect(DOCK_CARD_TITLES.session).toBe("This chat");
    expect(DOCK_CARD_TITLES.files).toBe("Results"); // pictures, and the pages and documents a turn made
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
    expect(dock(true, { run, board: doing })).not.toContain('id="dock-work" open=""');
    expect(dock(true, { board: doing })).toContain('id="dock-work" open=""');
  });
});
