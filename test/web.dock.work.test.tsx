import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Card, Step } from "../src/board/board.types.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { WorkCard } from "../src/web/components/work.card.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { WorkBody, workCount, workMeta, workSummary } from "../src/web/components/workspace.dock.work.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { endedLine } from "../src/web/components/workspace.dock.work.row.tsx";
import { doneRows } from "../src/web/components/workspace.dock.work.tabs.ts";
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
let stop = () => {};
beforeAll(() => LazyDockCards.preload());
afterEach(() => { stop(); stop = () => {}; });
const work = (b: Board | null, onAsk?: () => void) => renderToStaticMarkup(createElement(WorkBody, { board: b, onAsk }));

describe("the Work widget is the team's queue", () => {
  test("a head of counts, then stuck, to check, running, up next and done in that order", () => {
    const out = text(work(board([step("T-1", "next"), step("T-3", "review"), step("T-4", "blocked"), step("T-5", "doing"), step("T-6", "done")])));
    expect(out).toStartWith("Stuck 1 To check 1 Running 1 Up next 1");
    const at = ["Item 4", "Item 3", "Item 5", "Item 1", "Item 6"].map((name) => out.indexOf(name));
    expect(at.every((i) => i >= 0)).toBeTrue();
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
  test("what is parked on the owner is not the team's: the Needs you card has it", () => {
    const w = workSummary(board([step("T-1", "next", { parked: true }), step("T-2", "blocked", { parked: true }), step("T-3", "next")]));
    expect([w.next.map((s) => s.id), w.stuck, w.waiting]).toEqual([["T-3"], [], 1]);
  });
  test("a question in the debt is no row and no number here", () => {
    const out = text(work(board([step("T-1", "next")], [{ kind: "question", text: "waits on you: Bash" }])));
    expect(out).toContain("Up next · 1"); // one state: its heading, with no chip repeating it
    expect(out).not.toContain("Bash");
  });
  test("the next ones say for whom, the stuck ones why", () => {
    expect(text(work(board([step("T-1", "next", { owner: "tester" })])))).toContain("Up next for Tester");
    const stuck = text(work(board([step("T-3", "blocked", { why: "needs the API key" }), step("T-4", "blocked")])));
    expect(stuck).toContain("Stuck: needs the API key");
    expect(stuck).toContain("Stuck. Open to see why.");
  });
  test("a finished task is the manager's to check, and his only while it is in the Needs you list", async () => {
    const b = board([step("T-1", "review", { owner: "coder" }), step("T-2", "review"), step("T-3", "review", { why: "Not closed: merge not detected" })]);
    const before = text(work(b));
    expect(before).toContain("Coder finished. The manager checks it.");
    expect(before).toContain("Finished. Not closed yet: the change is not in the main version yet.");
    expect(before).not.toContain("Check it.");
    const view = { at: 1, count: 1, later: 0, partial: [], closed: [], items: [{ key: "finished:2:9", keys: ["finished:2:9"], kind: "finished", title: "x", at: 1, managerId: "m1", taskId: 2, tone: "warning", canSnooze: true }] } as NeedsView;
    stop = subscribeNeeds({ you: "x", on: () => () => {} } as unknown as ManagersSocket, () => {}, { fetch: async () => view, readOnly: () => false, doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear() {} } });
    await new Promise((r) => setImmediate(r));
    const after = text(work(b));
    expect(after.match(/See if the result/g)).toHaveLength(1);
    expect(work(b)).toMatch(/href="[^"]*task=T-2[^"]*"/);
  });
  test("a finished step with a question open for him says it waits for his answer", () => {
    const out = text(work(board([step("T-1", "review", { owner: "coder", waitsOnYou: true })])));
    expect(out).toContain("Coder finished. It waits for your answer.");
    expect(out).not.toContain("The manager checks it");
  });
  test("a stop by the watchdog is said in plain words", () => {
    const out = work(board([step("T-3", "blocked", { why: "stopped by the watchdog" })]));
    expect(text(out)).toContain("Stuck: The app stopped the helper, which hung or was cut off");
    expect(out).not.toContain("watchdog");
  });
  test("a long title keeps its full text on hover", () => {
    const long = "Worker governor and time limits ".repeat(7).slice(0, 200);
    expect(work(board([step("T-1", "review", { text: long, owner: "coder" })]))).toContain(`title="${long}"`);
  });
  test("7 tasks show 5 rows and the pager", () => {
    const out = work(board(Array.from({ length: 7 }, (_, i) => step(`T-${i + 1}`, "review"))));
    expect(out).toContain("Item 5");
    expect(out).not.toContain("Item 6");
    expect(out).toContain("1–5 of 7");
    expect(work(board([step("T-1", "review")]))).not.toContain("Next page");
  });
  test("title and footer add up: the unfinished ones in the title, the finished ones said in the footer", () => {
    const next = (n: number) => Array.from({ length: n }, (_, i) => step(`T-${i + 1}`, "next"));
    const withDone = board([...next(5), step("T-9", "done")]);
    expect(workCount(withDone)?.n).toBe(5);
    expect(text(work(withDone))).toContain("1–5 of 6 · 1 done");
    setCurrentLang("id");
    try {
      expect(workCount(withDone)?.many).toBe("tugas belum selesai");
      expect(text(work(withDone))).toContain("1–5 dari 6 · 1 selesai");
    } finally { setCurrentLang("en"); }
    const open = board([...next(3), step("T-7", "doing"), step("T-8", "doing")]);
    expect(workCount(open)?.n).toBe(5);
    expect(work(open)).not.toContain("Next page");
  });
  test("up next with nobody named: the sentence is for screen readers only", () => {
    const alone = work(board([step("T-1", "next")]));
    expect(alone).toContain('<span class="sr-only">Up next</span>');
    expect(alone).not.toContain('title="Up next"');
    expect(work(board([step("T-1", "next", { owner: "cody" })]))).toContain('title="Up next for Cody"');
  });
  test("running: who is on it", () => {
    const out = text(work(board([step("T-1", "doing", { owner: "coder" }), step("T-2", "doing")])));
    expect(out).toContain("Coder is working on it");
    expect(out).toContain("Someone is working on it");
  });
  test("cleanup items stay on the full board, and zero counts and task ids are never printed", () => {
    const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }, { kind: "todo", text: "a" }];
    const out = text(dock(true, { board: board([step("T-1", "doing")], debt) }));
    for (const bad of ["Not released", "Unverified", "TODO left", "177 unreleased", "r-a0ffe33c", "[verify"]) expect(out).not.toContain(bad);
    for (const b of [board(), board([step("T-1", "next")]), board([step("T-1", "doing")])]) for (const s of [text(work(b)), workMeta(b)]) expect(s).not.toMatch(/T-\d/);
  });
  test("it never says All clear: that is the Needs you list's to say", () => {
    expect(text(work(null))).toBe("No tasks yet. They appear when this manager plans work.");
    expect(text(work(board()))).toBe("Nothing queued See all work");
    expect(workMeta(null)).toBe("");
    expect(workMeta(board([step("T-1", "done")]))).toBe("Nothing queued");
    expect(workMeta(board([step("T-1", "review"), step("T-2", "blocked"), step("T-3", "doing")]))).toBe("2 waiting for the team · 1 in progress");
  });
});

describe("asking about a task", () => {
  const onAsk = () => {};
  test("every row has Ask named after the task", () => {
    const out = work(board([step("T-1", "next"), step("T-2", "review"), step("T-3", "blocked"), step("T-4", "doing"), step("T-5", "done")]), onAsk);
    for (const n of [1, 2, 3, 4, 5]) expect(out).toContain(`aria-label="Ask about Item ${n}"`);
  });
  test("a bare number works; no task number or no way to ask: no button", () => {
    expect(work(board([step("12", "next", { text: "Pay" })]), onAsk)).toContain('aria-label="Ask about Pay"');
    expect(work(board([step("R-x", "next")]), onAsk)).not.toContain('aria-label="Ask about');
    expect(work(board([step("T-1", "next")]))).not.toContain('aria-label="Ask about');
  });
  test("a topic name that only repeats the title's start draws no line; another name is shown", () => {
    const topics: Board["topics"] = [{ id: 1, name: "Make the login", hue: 0, steps: [], runs: [] }, { id: 2, name: "Footer", hue: 1, steps: [], runs: [] }];
    const out = work({ ...board([step("T-1", "next", { text: "Make the login page work" }), step("T-2", "next", { text: "Fix links" })]), topics }, onAsk);
    expect(out).not.toContain("About: </span>Make the login");
    expect(out).toContain('<span class="min-w-0 truncate"><span class="sr-only">About: </span>Footer</span>');
  });
});

describe("where a task comes from", () => {
  const own = step("T-1", "next", { text: "Make the login", from: { kind: "own" } });
  const piece = step("T-2", "next", { text: "Add the form", from: { kind: "request", id: 1, title: "Make the login" } });

  test("his request is not in the card while its pieces are, and the counts match", () => {
    const b = board([own, piece, step("T-3", "done", { from: { kind: "own" } })]);
    const out = work(b);
    expect(out).toContain("Add the form");
    expect(out).not.toContain('href="#/tasks?task=1"');
    expect(out).not.toContain("Item 3");
    expect(workSummary(b)).toMatchObject({ waiting: 1, done: [], yours: true });
    expect(workMeta(b)).toBe("1 waiting for the team");
  });

  test("each origin has its words, in the title too", () => {
    const out = work(board([
      piece,
      step("T-4", "next", { from: { kind: "plan", title: "Search plan" } }),
      step("T-5", "next", { from: { kind: "notes" } }),
      step("T-6", "next", { from: { kind: "manager" } }),
    ]));
    expect(out).toContain('title="From your request: Make the login"');
    // Visible words, not only for screen readers.
    expect(out).toContain('<span class="min-w-0 truncate">From your request: Make the login</span>');
    for (const words of ["From plan: Search plan", "From project notes", "Made by the manager"]) expect(out).toContain(`title="${words}"`);
  });

  test("only his own requests open: the empty lines do not say there is nothing to do", () => {
    const b = board([own]);
    expect(text(work(b))).toContain("No tasks right now. Your requests are in My requests.");
    expect(workMeta(b)).toBe("No tasks right now");
  });
});

describe("what is done", () => {
  test("newest first with when each ended; before the list loads, the board's done tasks show", () => {
    const rows = doneRows([
      { id: 1, title: "Old", status: "done", doneAt: 1_000, updatedAt: 1_000 },
      { id: 2, title: "Dropped", status: "cancelled", doneAt: null, updatedAt: 5_000 },
      { id: 3, title: "New", status: "done", doneAt: 9_000, updatedAt: 9_000, createdAt: 500 },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["T-3", "T-2", "T-1"]);
    expect(rows[0]!.createdAt).toBe(500);
    expect(rows[1]).toEqual({ id: "T-2", title: "Dropped", cancelled: true, at: 5_000 });
    const H = 3_600_000;
    const noon = new Date(2026, 11, 26, 12, 0).getTime();
    expect(endedLine({ cancelled: false, at: noon - 3 * H }, noon)).toBe("Done 09:00 · 3h ago");
    expect(endedLine({ cancelled: true, at: noon - 30 * 24 * H }, noon)).toBe("Cancelled Nov 26, 12:00");
    expect(endedLine({ cancelled: false, at: null }, H)).toBe("Done");
    expect(text(work(board([step("T-1", "done")])))).toContain("Item 1 Done");
  });
});

describe("the closing card", () => {
  beforeAll(() => { setSystemTime(new Date("2026-12-30T00:00:00Z")); }); // a stamp of another year also names the year
  afterAll(() => { setSystemTime(); });
  const card = (over: Partial<Card> = {}): Card => ({ at: "2026-12-14T10:00:00Z", state: "open", done: [], debt: [], next: ["Build it"], open: 24, ...over });
  const html = (c: Card) => text(renderToStaticMarkup(createElement(WorkCard, { card: c })));
  const steps = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `T-${from + i}`, text: `T-${from + i} Task ${from + i}` }));
  test("Still open: 24 is split into what is next, to check and stuck, each opening its list", () => {
    expect(html(card({ openBy: { next: steps(7), check: steps(12, 10), stuck: steps(2, 30) } }))).toBe("21 waiting for the team Dec 14, 10:00 7 next 12 to check 2 stuck");
    expect(html(card({ openBy: { next: steps(1), check: [], stuck: [] } }))).toBe("1 waiting for the team Dec 14, 10:00 1 next");
  });
  test("a card of an older host, or with only running work, keeps the number it has", () => {
    expect(html(card())).toBe("Still open: 24 Dec 14, 10:00 Next Build it");
    expect(html(card({ open: 1, next: [], openBy: { next: [], check: [], stuck: [] } }))).toBe("Still open: 1 Dec 14, 10:00");
  });
});

describe("no ids for the owner", () => {
  const steps = [{ ...step("T-12", "doing"), text: "T-12 Add login" }, { ...step("T-13", "review"), text: "T-13 Write docs" }];
  const debt: Board["debt"] = [{ kind: "unverified", text: "[verify r-a0ffe33c · risk low]", ref: "r-a0ffe33c" }, { kind: "unreleased", text: "177 unreleased changes" }];
  test("neither the board nor the dock's Work widget prints T-n, report ids or the verify command", () => {
    const b = { ...board(steps, debt), now: [{ kind: "worker" as const, who: "coder", task: "T-12 Add login", last: "Edit", stalled: false }] };
    const full = renderToStaticMarkup(createElement(WorkBoard, { board: b, loading: false, error: null, onClose: () => {} }));
    for (const out of [full, work(b)].map(text)) {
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
    expect([...DOCK_CARD_IDS]).toEqual(["video", "needs","since", "connection", "machine", "requests", "work", "now", "terminal", "coming", "people", "browser", "files", "notes", "telegram", "learning"]);
    expect(orderCards(["now", "work", "coming"]).slice(2, 10)).toEqual(["since", "connection", "machine", "now", "terminal", "requests", "work", "coming"]);
    expect(DOCK_CARD_TITLES.session).toBe("This chat");
    expect(DOCK_CARD_TITLES.files).toBe("Results"); // pictures, and the pages and documents a turn made
  });
  test("the dock renders Tasks above Working now, with the titles from the registry", () => {
    const run = { speaker, live: true, mood: "planning" as const, label: "Planning…", bots: [], shells: [], shellInfos: [] };
    const out = dock(true, { run, board: board([{ id: "T-1", text: "Pay", state: "review" }]) });
    expect(out.indexOf('id="dock-work"')).toBeGreaterThan(-1);
    expect(out.indexOf('id="dock-work"')).toBeLessThan(out.indexOf('id="dock-now"'));
    expect(out).toContain(">Working now<");
  });
  test("a task in progress makes Tasks a block, also while the chat runs", () => {
    const doing = board([{ id: "T-1", text: "Pay", state: "doing" }]);
    const run = { speaker, live: true, mood: "planning" as const, label: "Planning…", bots: [], shells: [], shellInfos: [] };
    for (const out of [dock(true, { run, board: doing }), dock(true, { board: doing })]) {
      expect(out).toContain('id="dock-work" open=""');
      // The title carries the 1, so the line beside it does not say it again.
      expect(out).toContain(", 1 unfinished task");
      expect(out).toContain(">in progress<");
    }
  });
});
