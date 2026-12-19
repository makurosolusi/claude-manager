import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { JobsFloat } from "../src/web/components/jobs.float.tsx";
import { WORK_STATUSES, WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import { TeamCard } from "../src/web/components/workspace.dock.team.tsx";
import { TeamView } from "../src/web/components/workspace.team.tsx";
import type { JobsData } from "../src/web/lib/workspace.floats.use.ts";
import type { Bot } from "../src/web/lib/workspace.team.ts";

// Wave 3 live state: the Jobs header dot, the Work widget's "See all work" link per tab, the Team widget's bot cap.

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
    expect(on).toContain("Jobs: 2 running");
    expect(header(0)).not.toContain("animate-ping");
  });
});

describe("Work widget See all work", () => {
  test("opens the Tasks page filtered to the selected tab", () => {
    const html = renderToStaticMarkup(<WorkBody board={board([step("T-1", "doing")])} />);
    expect(html).toMatch(/<a href="[^"]*view=tasks[^"]*status=todo%2Creview%2Cblocked[^"]*"[^>]*>See all work<\/a>/);
    expect(WORK_STATUSES.doing).toBe("in_progress");
    expect(WORK_STATUSES.done).toBe("done,cancelled");
  });
});

describe("Team widget", () => {
  test("the expanded bot list shows 5 and offers Show more for the rest", () => {
    const html = renderToStaticMarkup(<TeamCard team={team} bots={bots(8)} managerId="m1" workers={null} readOnly />);
    const list = html.slice(html.indexOf('aria-label="Bots"'));
    expect(list.match(/>bot\d</g)?.length).toBe(5);
    expect(html).toContain("Show more (3 left)");
  });
  test("the uncapped team view lists every bot and never offers Show more", () => {
    const html = renderToStaticMarkup(<TeamView team={team} bots={bots(8)} managerId="m1" workers={null} readOnly />);
    expect(html.match(/>bot\d</g)?.length).toBe(8);
    expect(html).not.toContain("Show more");
  });
});
