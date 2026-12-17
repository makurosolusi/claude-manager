import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { sessionMeta, workMeta, workSummary } from "../src/web/components/workspace.dock.cards.tsx";
import { DOCK_CARDS_KEY } from "../src/web/lib/workspace.layout.ts";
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

const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
afterEach(() => { store.clear(); g.localStorage = real; });

describe("the dock", () => {
  test("docked it is the 280 px aside#chat-dock with every card open", () => {
    const out = dock(true);
    expect(out).toContain('<aside id="chat-dock"');
    expect(out).toContain("width:280px");
    for (const id of ["running", "session", "work"]) expect(out).toMatch(new RegExp(`<details id="dock-${id}" open=""`));
    expect(out).not.toContain('id="dock-team"');
  });
  test("in the drawer it is a plain div with the same id, never an aside", () => {
    const out = dock(false);
    expect(out).toContain('<div id="chat-dock"');
    expect(out).not.toContain("<aside");
  });
  test("collapsed cards are read back from storage", () => {
    g.localStorage = fake;
    store.set(DOCK_CARDS_KEY, "session,work");
    const out = dock(true);
    expect(out).toMatch(/<details id="dock-running" open=""/);
    expect(out).not.toMatch(/<details id="dock-session" open/);
    expect(out).not.toMatch(/<details id="dock-work" open/);
  });
  test("the Work card never prints raw debt text, ids or key=value dumps", () => {
    const raw = "[verify r-a0ffe33c · researcher/opus · track new · key=1 claims 0/0 verified]";
    const out = dock(true, { board: board([step("T-1", "doing")], [{ kind: "unverified", text: raw, ref: "r-a0ffe33c" }]) });
    for (const bad of ["[verify", "r-a0ffe33c", "key=", "claims 0/0"]) expect(out).not.toContain(bad);
    expect(out).toContain(">Unverified<");
    expect(out).toContain("Open board");
  });
  test("a team chat adds the Team card, with its bot count in the title row", () => {
    // test-only: the fields TeamView reads
    const team = { id: "default", name: "Default", implicit: true, manager: "manager", roster: ["coder"], purpose: "" } as unknown as NonNullable<DockData["team"]>["team"];
    const bots = [{ name: "coder", job: "writes code", model: "opus", state: "working" as const }];
    const out = dock(true, { team: { team, bots, managerId: "m1", workers: null, readOnly: false } });
    expect(out).toMatch(/<details id="dock-team" open=""/);
    expect(out).toContain("1 bot · 1 working");
  });
  test("a chat adds the Files card, which lists its images (Show in chat wired through onLocate)", () => {
    expect(dock(true)).not.toContain('id="dock-files"');
    const out = dock(true, { files: { managerId: "m1", refresh: 0, onLocate: () => {} } });
    expect(out).toMatch(/<details id="dock-files" open=""/);
    expect(out).toContain("Loading…");
  });
  test("Session shows the model, a context meter and the cost", () => {
    const out = dock(true);
    expect(out).toContain("opus-4-7");
    expect(out).toContain('role="meter"');
    expect(out).toContain('aria-valuenow="62"');
    expect(out).toContain("62% left");
    expect(out).toContain("$0.42");
    expect(sessionMeta({ usedPct: 38, costUsd: 0.42 })).toBe("62% left · $0.42");
    expect(sessionMeta({ usedPct: null, costUsd: 0 })).toBe("");
  });
  test("Running says so when idle, and lists a working bot as a button that opens it", () => {
    expect(dock(true)).toContain("Nothing is running.");
    const bot = { taskId: "t1", name: "coder", nickname: "Rita", step: "Reading files", since: "2026-12-14T10:00:00Z", task: "fix the bug" };
    const out = dock(true, { run: { ...data().run, live: true, mood: "waiting", label: "Waiting on 1 bot", bots: [bot], onOpenWorker: () => {} } });
    expect(out).toContain("Waiting on 1 bot");
    expect(out).toContain("Rita, fix the bug, Reading files. Open its live view");
    expect(out).not.toContain("Nothing is running.");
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

describe("compact team card", () => {
  const bot = (name: string, state: "idle" | "working") => ({ name, job: "", model: "opus", state });
  // test-only: the fields TeamView reads
  const team = { id: "default", name: "Default", implicit: true, manager: "manager", roster: [], purpose: "" } as unknown as NonNullable<DockData["team"]>["team"];
  test("working bots are listed with their status; idle ones fold into one summary row", () => {
    const bots = [bot("coder", "working"), ...Array.from({ length: 9 }, (_, i) => bot(`idle${i}`, "idle"))];
    const out = dock(true, { team: { team, bots, managerId: "m1", workers: null, readOnly: false } });
    expect(out).toContain('aria-label="Bots at work"');
    expect(out).toContain(">Working<");
    expect(out).toContain("9 idle");
    expect(out).toContain("+3"); // six faces and the rest as a chip, so the count and the faces agree
    expect(out).not.toContain("the rest quiet");
    expect(out).toContain("max-h-56");
  });
  test("an all-idle team is one quiet row", () => {
    const out = dock(true, { team: { team, bots: [bot("a", "idle"), bot("b", "idle")], managerId: "m1", workers: null, readOnly: false } });
    expect(out).toContain(">2 bots<");
    expect(out).toContain('title="The whole team is quiet"');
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

describe("status line", () => {
  const props = { speaker, live: true, mood: "waiting" as const, label: "waiting on 4 bots" };
  const team = { workers: [], pool: [], entries: [], onOpenChanges: () => {} };
  test("with a team it is a section with the manager's line and no bare chevron button", () => {
    const out = renderToStaticMarkup(createElement(ActivityStrip, { ...props, team }));
    expect(out).toContain("<section");
    expect(out).toContain("Max");
    expect(out).toContain("waiting on 4 bots");
    expect(out).not.toContain("aria-controls");
  });
  test("an ended turn shows its summary", () => {
    const out = renderToStaticMarkup(createElement(ActivityStrip, { ...props, live: false, summary: "3 bots · 4m · $0.38", outcome: "done", team }));
    expect(out).toContain("3 bots · 4m · $0.38");
    expect(out).not.toContain("View changes");
  });
  test("an idle team with nothing to say renders nothing", () => {
    expect(renderToStaticMarkup(createElement(ActivityStrip, { ...props, live: false, team }))).toBe("");
  });
  test("without a team (the terminal view) it stays a plain section", () => {
    const out = renderToStaticMarkup(createElement(ActivityStrip, props));
    expect(out).toContain("<section");
    expect(out).not.toContain("aria-controls");
  });
});
