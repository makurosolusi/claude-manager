import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { JobsFloat } from "../src/web/components/jobs.float.tsx";
import { WORK_STATUSES, WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import { TeamView } from "../src/web/components/workspace.team.tsx";
import type { JobsData } from "../src/web/lib/workspace.floats.use.ts";
import type { Bot } from "../src/web/lib/workspace.team.ts";

// Wave 3 live state: the Jobs header dot, the Work widget's "See all work" link per tab, the whole team list.

// test-only fixtures
const jobsData = { jobs: [], loading: false, error: null, lastRun: () => undefined } as unknown as JobsData;
const header = (running: number) => renderToStaticMarkup(<JobsFloat badge={{ running, failed: false }} data={jobsData} refresh={() => {}} />);
const step = (id: string, state: Step["state"]): Step => ({ id, text: `Item ${id}`, state });
const board = (steps: Step[]): Board => ({ managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps, debt: [], card: null });
const team = { id: "default", name: "Default", purpose: "", roster: [], icon: null, color: null } as unknown as DivisionView;
const bots = (n: number): Bot[] => Array.from({ length: n }, (_, i) => ({ name: `bot${i}`, job: "", model: "m", state: "idle" }) as Bot);

describe("Jobs header button", () => {
  test("a pulsing dot (motion-safe only) shows while jobs run, and none otherwise", () => {
    const on = header(2);
    expect(on).toContain("motion-safe:animate-ping");
    expect(on).toContain("motion-reduce:hidden");
    expect(on).toContain("Schedule: 2 running");
    expect(header(0)).not.toContain("animate-ping");
  });
});

describe("Work widget See all work", () => {
  test("opens the Tasks page filtered to the opened part", () => {
    const g = globalThis as unknown as { localStorage?: unknown };
    const saved = g.localStorage;
    g.localStorage = { getItem: () => "check", setItem: () => {} };
    const html = renderToStaticMarkup(<WorkBody board={board([step("T-1", "review")])} />);
    g.localStorage = saved;
    expect(html).toMatch(/<a href="[^"]*view=tasks[^"]*status=review[^"]*"[^>]*>See all work<\/a>/);
    expect(WORK_STATUSES.doing).toBe("in_progress");
    expect(WORK_STATUSES.done).toBe("done,cancelled");
  });
});

describe("Working now's large view", () => {
  test("the team view lists every bot and never offers Show more", () => {
    const html = renderToStaticMarkup(<TeamView team={team} bots={bots(8)} managerId="m1" workers={null} readOnly />);
    expect(html.match(/>bot\d</g)?.length).toBe(8);
    expect(html).not.toContain("Show more");
  });
});
