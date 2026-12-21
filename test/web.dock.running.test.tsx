import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { runMeta, sessionMeta } from "../src/web/components/workspace.dock.cards.tsx";
import { teamMeta } from "../src/web/components/workspace.dock.team.tsx";
import { activityOf } from "../src/web/lib/workspace.turn.ts";
import { botsOf } from "../src/web/lib/workspace.team.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const board = (steps: Step[] = [], debt: Board["debt"] = []): Board => ({ managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps, debt, card: null });
const data = (over: Partial<DockData> = {}): DockData => ({
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: board(), onOpenBoard: () => {}, ...over,
});
const dock = (docked: boolean, over: Partial<DockData> = {}) => renderToStaticMarkup(createElement(ChatDock, { docked, ...data(over) }));

describe("Running, Session, Team and Files cards", () => {
  test("a team chat adds the Team card, with its bot count in the title row", () => {
    // test-only: the fields TeamView reads
    const team = { id: "default", name: "Default", implicit: true, manager: "manager", roster: ["coder"], purpose: "" } as unknown as NonNullable<DockData["team"]>["team"];
    const bots = [{ name: "coder", job: "writes code", model: "opus", state: "working" as const }];
    const out = dock(true, { team: { team, bots, managerId: "m1", workers: null, readOnly: false } });
    expect(out).toMatch(/<details id="dock-team" open=""/);
    expect(out).toContain("Coder is working.");
    expect(out).toContain("1 working");
    expect(out).not.toContain("0 working");
  });
  test("a chat adds the Files card, which lists its images (Show in chat wired through onLocate)", () => {
    expect(dock(true)).not.toContain('id="dock-files"');
    const out = dock(true, { files: { managerId: "m1", refresh: 0, onLocate: () => {} } });
    expect(out).toMatch(/<details id="dock-files" open=""/);
    expect(out).toContain("Loading…");
  });
  test("This chat shows the model, the memory left as a meter and the cost so far", () => {
    const out = dock(true);
    expect(out).toContain("Opus 4.7");
    expect(out).toContain('role="meter"');
    expect(out).toContain('aria-valuenow="62"');
    expect(out).toContain(">Memory left<");
    expect(out).toContain(">62%<");
    expect(out).toContain(">Cost so far (est.)<");
    expect(out).toContain("$0.42");
    expect(out).not.toMatch(/Context|not reported yet/);
    expect(sessionMeta({ usedPct: 38, costUsd: 0.42 })).toBe("62% memory left · est. $0.42");
    expect(sessionMeta({ usedPct: null, costUsd: 0 })).toBe("");
  });
  test("an unknown cost and memory read in words, not a dash", () => {
    const out = dock(true, { session: { model: "claude-opus-4-7", usedPct: null, costUsd: 0 } });
    expect(out).toContain('muted-foreground">not reported yet</span>');
    expect(out).toContain(">Memory left<");
    expect(out).not.toContain("—");
  });
  test("Running says so when nothing else runs, and lists a working bot as a button that opens it", () => {
    expect(dock(true)).toContain(">Nothing else is running<");
    expect(dock(true)).toContain("Bots and background commands show here while they work.");
    expect(dock(true)).toContain("Max is not working right now");
    const bot = { taskId: "t1", name: "coder", nickname: "Rita", step: "Reading files", since: "2026-12-14T10:00:00Z", task: "fix the bug" };
    const out = dock(true, { run: { ...data().run, live: true, mood: "waiting", label: "Waiting on 1 bot", bots: [bot], onOpenWorker: () => {} } });
    expect(out).toContain("Max is waiting on 1 bot");
    expect(out).toContain("Working on Fix the bug");
    expect(out).toContain("(coder)");
    expect(out).toContain("Rita, Fix the bug, Reading files. Open its live view");
    expect(out).not.toContain("Nothing else is running");
    expect(out).toContain('<span class="sr-only">Working</span>');
    expect(dock(true)).not.toContain('<span class="sr-only">Working</span>');
  });
  test("Running lists 5 at a time, with Show more (N left)", () => {
    const bots = Array.from({ length: 7 }, (_, i) => ({ taskId: `t${i}`, name: "coder", nickname: `Bot${i}`, step: "Reading files", since: "2026-12-14T10:00:00Z", task: `job ${i}` }));
    const out = dock(true, { run: { ...data().run, live: true, mood: "waiting", label: "Waiting on 7 bots", bots, onOpenWorker: () => {} } });
    expect(out).toContain("Working on Job 4");
    expect(out).not.toContain("Working on Job 5");
    expect(out).toContain("Show more (2 left)");
  });
  test("a bot with no task shows its step; a 200-character task wraps to two lines and keeps its tooltip", () => {
    const base = { taskId: "t1", name: "coder", nickname: "Rita", step: "Editing files", since: "2026-12-14T10:00:00Z" };
    const run = (task?: string) => ({ ...data().run, live: true, mood: "waiting" as const, label: "Waiting on 1 bot", bots: [{ ...base, ...(task ? { task } : {}) }], onOpenWorker: () => {} });
    expect(dock(true, { run: run() })).toContain(">Editing files<");
    const long = "x".repeat(200);
    const out = dock(true, { run: run(long) });
    expect(out).toContain(`title="${long} · Editing files"`);
    expect(out).toMatch(/class="line-clamp-2 break-words[^"]*">Working on Xx{199}</);
    expect(out).toContain('<span class="flex min-w-0 flex-1 flex-col">');
  });
  test("Running's summary never says 0 running", () => {
    const r = data().run;
    expect(runMeta(r)).toBe("Max is free");
    expect(runMeta({ ...r, live: true, label: "Planning…" })).toBe("Max is planning");
    const bot = { taskId: "t1", name: "coder", nickname: "Rita", step: "Reading files", since: "2026-12-14T10:00:00Z" };
    expect(runMeta({ ...r, live: true, label: "Waiting on 1 bot", bots: [bot, { ...bot, taskId: "t2" }] })).toBe("Max is waiting on 1 bot · 2 running");
    expect(dock(true)).not.toContain("0 running");
  });
  test("Running keeps every bot Team shows as working: both read the workers running or stopping", () => {
    const w = (taskId: string, type: string, status: string) => ({ taskId, type, status, startedAt: "2026-12-14T10:00:00Z", description: "d" }) as unknown as WorkerView;
    const workers = [w("a", "coder", "running"), w("b", "reviewer", "stopping"), w("c", "tester", "paused"), w("d", "coder", "running")];
    const running = activityOf(true, workers, []).bots.map((b) => b.taskId);
    const working = botsOf({ roster: ["coder", "reviewer", "tester"] }, [], workers, {}).filter((b) => b.state === "working").map((b) => b.worker!.taskId);
    for (const id of working) expect(running).toContain(id);
  });
});

describe("compact team card", () => {
  const bot = (name: string, state: "idle" | "working" | "paused") => ({ name, job: "", model: "opus", state });
  // test-only: the fields TeamView reads
  const team = { id: "default", name: "Default", implicit: true, manager: "manager", roster: [], purpose: "" } as unknown as NonNullable<DockData["team"]>["team"];
  const teamOf = (bots: ReturnType<typeof bot>[]) => ({ team, bots, managerId: "m1", workers: null, readOnly: false });
  const idle = (n: number, from = 0) => Array.from({ length: n }, (_, i) => bot(`idle${from + i}`, "idle"));
  test("working bots are one sentence, the free ones a count; faces cap at five, then Show more", () => {
    const out = dock(true, { team: teamOf([bot("coder", "working"), ...idle(9)]) });
    expect(out).toContain("Coder is working.");
    expect(out).toContain("9 are free.");
    expect(out).not.toContain('aria-label="Bots at work"');
    expect(out).not.toContain("9 idle");
    expect(out).toContain("Show more (5 left)"); // five faces of ten bots
    expect(out).toContain("max-h-56");
    expect(out).toContain("1 working · 9 free");
  });
  test("the sentence for 0, 1, 2 and 3 or more working bots", () => {
    const sentence = (n: number) => dock(true, { team: teamOf([...Array.from({ length: n }, (_, i) => bot(["coder", "reviewer", "tester", "writer"][i]!, "working")), ...idle(2)]) });
    expect(sentence(0)).toContain("All 2 are free.");
    expect(sentence(0)).not.toMatch(/0 working|0 are|are working/);
    expect(sentence(1)).toContain("Coder is working.");
    expect(sentence(2)).toContain("Coder and Reviewer are working.");
    expect(sentence(3)).toContain("3 are working.");
    expect(sentence(3)).not.toContain("Writer");
  });
  test("a paused bot gets its own line, and no paused bot means no such line", () => {
    expect(dock(true, { team: teamOf([bot("coder", "paused"), ...idle(2)]) })).toContain("Coder is paused.");
    expect(dock(true, { team: teamOf(idle(2)) })).not.toContain("paused.");
  });
  test("an all-idle team says so and summarises as its bot count", () => {
    const out = dock(true, { team: teamOf(idle(2)) });
    expect(out).toContain("All 2 are free.");
    expect(out).toContain(">2 bots<");
    expect(teamMeta([])).toBe("");
    expect(teamMeta(teamOf([bot("a", "working"), bot("b", "idle")]).bots as never)).toBe("1 working · 1 free");
  });
  test("a 200-character bot name wraps instead of overflowing", () => {
    const out = dock(true, { team: teamOf([bot("n".repeat(200), "working")]) });
    expect(out).toMatch(/<span class="min-w-0 break-words">N{1}n{199} is working\.<\/span>/);
  });
});
