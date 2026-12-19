import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { sessionMeta } from "../src/web/components/workspace.dock.cards.tsx";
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
