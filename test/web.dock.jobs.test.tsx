import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JOBS_SHOWN, JobsView, jobsForWidget, jobsMeta, nextText } from "../src/web/components/workspace.dock.jobs.tsx";
import type { JobRun, JobView } from "../src/web/lib/jobs.client.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-19T10:00:00.000Z");
const job = (id: string, over: Partial<JobView> = {}): JobView => ({
  id, type: "schedule", agent: "researcher", project: "/work/acme/app", brief: `Brief number ${id.slice(1)}`, schedule: { at: "09:00", days: [1, 2, 3, 4, 5], tz: "UTC" },
  caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: "2026-12-29T10:00:00.000Z", status: "active", runs: 3, failStreak: 0,
  nextDueAt: "2026-12-19T13:00:00.000Z", createdBy: "owner", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", spentToday: 0, waitingForOk: false, ...over,
});
const run = (jobId: string, status: JobRun["status"]): JobRun => ({ id: "r1", jobId, n: 1, managerId: "m1", startedAt: "2026-12-19T09:00:00.000Z", status });
const runsOf = (m: Record<string, JobRun["status"]>) => (id: string) => (m[id] ? run(id, m[id]!) : undefined);
const view = (jobs: JobView[], runs: Record<string, JobRun["status"]> = {}) => renderToStaticMarkup(createElement(JobsView, { jobs, lastRun: runsOf(runs), now: NOW }));
/** Visible text only (tags and the href that carries the job id dropped). */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the Scheduled jobs widget", () => {
  test("joins the registry after Notes, titled Scheduled jobs", () => {
    expect(DOCK_CARD_IDS.indexOf("jobs")).toBe(DOCK_CARD_IDS.indexOf("notes") + 1);
    expect(DOCK_CARD_TITLES.jobs).toBe("Scheduled jobs");
  });
  test("the header counts scheduled, running and failed jobs, and leaves a zero part out", () => {
    const jobs = [job("j1"), job("j2"), job("j3", { status: "paused" })];
    expect(jobsMeta(jobs, runsOf({ j1: "running" }))).toBe("2 scheduled · 1 running");
    expect(jobsMeta(jobs, runsOf({ j2: "failed" }))).toBe("2 scheduled · 1 failed");
    expect(jobsMeta([job("j1", { status: "paused" })], runsOf({}))).toBe("");
    expect(jobsMeta([], runsOf({}))).toBe("");
  });
  test("running first, a failed last run next, then the rest in their order", () => {
    const jobs = [job("j1"), job("j2"), job("j3")];
    expect(jobsForWidget(jobs, runsOf({ j3: "running", j2: "timeout" })).map((j) => j.id)).toEqual(["j3", "j2", "j1"]);
  });
  test("each state reads in words, with no job id on screen", () => {
    const out = text(view([job("j1"), job("j2"), job("j3"), job("j4", { status: "paused" })], { j1: "running", j2: "failed", j3: "ok" }));
    expect(out).toContain("Running now");
    expect(out).toContain("Last run failed");
    expect(out).toContain("Next: Today");
    expect(out).toContain("Paused");
    expect(out).not.toMatch(/\bj\d\b/);
  });
  test("the next run reads as a day and time; a passed one as starting soon", () => {
    expect(nextText("2026-12-19T13:00:00.000Z", NOW)).toMatch(/^Next: Today \d\d:\d\d$/);
    expect(nextText("2026-12-19T09:00:00.000Z", NOW)).toBe("Starting soon");
    expect(nextText(undefined, NOW)).toBe("No next run");
  });
  test("no jobs says how to add one", () => {
    const out = view([]);
    expect(text(out)).toContain("No scheduled jobs. Ask a manager to run something on a schedule, or add one on the Jobs page");
    expect(out).toContain('href="#/jobs"');
  });
  test("a 200-character brief wraps to 2 lines with the full text on hover; only the first few show", () => {
    const long = "Summarise the open issues and mail them ".repeat(6).slice(0, 200);
    const jobs = [job("j1", { brief: long }), ...[2, 3, 4, 5, 6, 7].map((n) => job(`j${n}`))];
    const out = view(jobs);
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/class="line-clamp-2 min-w-0[^"]*" title=/);
    expect(out).toContain("max-sm:min-h-11");
    expect(out).not.toContain(`Brief number ${JOBS_SHOWN + 1}`);
    expect(text(out)).toContain(`See ${jobs.length - JOBS_SHOWN} more on the Jobs page`);
  });
});
