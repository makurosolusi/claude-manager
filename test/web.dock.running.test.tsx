import { beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { NowBody, nowMeta, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { SessionBody, SessionLine } from "../src/web/components/workspace.dock.session.tsx";
import { NUMBERS_KEY, readNumbers, withKnown, writeNumbers } from "../src/web/lib/workspace.session.numbers.ts";
import { activityOf } from "../src/web/lib/workspace.turn.ts";
import { botsOf } from "../src/web/lib/workspace.team.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";

beforeAll(() => LazyDockCards.preload());

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true, call: "robin" };
const idle: RunData = { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] };
const w = (taskId: string, type: string, status: string, description = "d") => ({ taskId, type, status, startedAt: "2026-12-14T10:00:00Z", description }) as unknown as WorkerView;
// test-only: the fields the card reads
const team = (workers: WorkerView[] = []): NonNullable<DockData["team"]> => ({ team: { id: "default", name: "Default", implicit: true, manager: "manager", roster: ["coder"], purpose: "" } as never, bots: [], managerId: "m1", workers, readOnly: false, hidePaths: false });
const dock = (run: Partial<RunData> = {}, over: Partial<DockData> = {}) => renderToStaticMarkup(createElement(ChatDock, {
  docked: true, run: { ...idle, ...run }, session: { usedPct: null, costUsd: 0 }, board: null, onOpenBoard: () => {}, ...over,
}));
const bot = { taskId: "t1", name: "coder", nickname: "Cody", step: "Reading files", since: "2026-12-14T10:00:00Z", task: "fix the bug" };
const team2: Partial<RunData> = { live: true, mood: "waiting", label: "Waiting on 1 bot", bots: [bot], onOpenWorker: () => {} };
/** Visible text only. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("Working now", () => {
  test("is one closed line when nothing runs and there is no team", () => {
    expect(text(dock())).toContain("Working now Nobody");
    expect(dock()).not.toContain('id="dock-now" open=""');
  });
  test("says who, on what and for how long, with one name for a helper, and its face in the head", () => {
    const out = dock(team2, { team: team() });
    expect(out).toMatch(/<details id="dock-now" open=""/);
    expect(text(out)).toContain("Cody (coder)");
    expect(out).toContain("Working on Fix the bug");
    expect(out).toContain("Cody, Fix the bug, Reading files. Open its live view");
    expect(out).toMatch(/<summary[^>]*>.*Working now.*<span aria-hidden="true" class="flex shrink-0[^"]*">.*<\/summary>/);
    expect(text(out)).not.toContain("Robin is waiting on"); // the helper's own row says it
    expect(out).toMatch(/href="#\/divisions[^"]*"[^>]*>Whole team</);
  });
  test("a question for the owner: \"waits for you\" in the warning tone, not \"is planning\"", () => {
    const out = dock({ live: true, mood: "planning", label: "Planning…", waiting: true });
    expect(text(out)).toContain("Robin waits for you");
    expect(out).toContain('<span class="text-tone-warning-fg">waits for you</span>');
    expect(out).not.toContain("is planning");
    expect(text(dock({ live: true, mood: "planning", label: "Planning…" }))).toContain("Robin is planning");
  });
  test("a paused helper waits for the owner too, as the strip above the chat says", () => {
    const out = dock({}, { team: team([w("p", "tester", "paused", "Try it on a phone"), w("d", "coder", "completed")]) });
    expect(text(out)).toContain("Tess (tester)");
    expect(text(out)).toContain("waits for you · Try it on a phone");
    expect(text(out)).not.toContain("(coder)");
  });
  test("the closed card in one line", () => {
    expect(nowMeta({ working: 2, waiting: 1 })).toBe("2 working · 1 waits for you");
    expect(nowMeta({ working: 0, waiting: 0 })).toBe("Nobody");
  });
  test("5 rows a page; a step stands in for a missing task; a long task wraps and keeps its tooltip", () => {
    const body = (bots: RunData["bots"]) => renderToStaticMarkup(createElement(NowBody, { run: { ...idle, ...team2, bots } }));
    const out = body(Array.from({ length: 7 }, (_, i) => ({ ...bot, taskId: `t${i}`, task: `job ${i}` })));
    expect(out).toContain("Working on Job 4");
    expect(out).not.toContain("Working on Job 5");
    expect(out).toContain("1–5 of 7");
    expect(body([{ ...bot, task: undefined }])).toContain(">Reading files<");
    const long = "x".repeat(200);
    expect(body([{ ...bot, task: long }])).toContain(`title="${long} · Reading files"`);
  });
  test("keeps every helper the team list shows as working: both read the workers running or stopping", () => {
    const workers = [w("a", "coder", "running"), w("b", "reviewer", "stopping"), w("c", "tester", "paused"), w("d", "coder", "running")];
    const running = activityOf(true, workers, []).bots.map((b) => b.taskId);
    const working = botsOf({ roster: ["coder", "reviewer", "tester"] }, [], workers, {}).filter((b) => b.state === "working").map((b) => b.worker!.taskId);
    for (const id of working) expect(running).toContain(id);
  });
});

describe("This chat, one line in the head", () => {
  const line = (over: object) => renderToStaticMarkup(createElement(SessionLine, { session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42, ...over } }));
  test("model, memory left, what this chat cost and today's cost; the details open on click", () => {
    const out = line({ today: { usd: 3.1, at: Date.now() } });
    expect(text(out)).toContain("Opus 4.7 · 62% memory left · this chat $0.42 · today $3.10");
    expect(out).toMatch(/<details id="dock-session" class/);
    expect(out).toContain('aria-valuenow="62"');
  });
  test("a part nobody reported is left out; nothing known, nothing shown", () => {
    expect(text(line({ usedPct: null, costUsd: 0 }))).toContain("Opus 4.7");
    expect(text(line({ usedPct: null, costUsd: 0 }))).not.toContain(" · ");
    expect(line({ model: undefined, usedPct: null, costUsd: 0 })).toBe("");
  });
  test("a paused chat keeps its last known numbers, with their time", () => {
    const at = new Date(2026, 11, 19, 14, 2).getTime();
    const known = { usedPct: 10, costUsd: 13.76, at };
    expect(withKnown({ usedPct: null, costUsd: 0 }, known)).toEqual({ usedPct: 10, costUsd: 13.76, at });
    expect(withKnown({ usedPct: 20, costUsd: 14 }, known)).toEqual({ usedPct: 20, costUsd: 14 });
    setSystemTime(new Date(at + 5 * 60_000));
    expect(text(renderToStaticMarkup(createElement(SessionBody, { session: { usedPct: 10, costUsd: 13.76, at } })))).toContain("as of 14:02 · 5m ago, when this chat last ran");
    setSystemTime();
  });
  test("the numbers are remembered by chat, the oldest dropped; junk or blocked storage means none", () => {
    const g = globalThis as unknown as { localStorage?: unknown };
    const real = g.localStorage;
    const store = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    try {
      for (let i = 0; i < 60; i++) writeNumbers(`c${i}`, { usedPct: i, costUsd: 1, at: i });
      expect(readNumbers("c59")).toEqual({ usedPct: 59, costUsd: 1, at: 59 });
      expect(readNumbers("c1")).toBeNull();
      store.set(NUMBERS_KEY, "[1]");
      expect(readNumbers("c59")).toBeNull();
      g.localStorage = { getItem: () => { throw new Error("blocked"); } };
      expect(readNumbers("c59")).toBeNull();
    } finally { g.localStorage = real; }
  });
});
