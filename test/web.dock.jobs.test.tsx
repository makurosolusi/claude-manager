import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JOBS_SHOWN, JobsView, jobsForWidget, jobsMeta, nextText } from "../src/web/components/workspace.dock.jobs.tsx";
import { EXAMPLE_JOBS } from "../src/web/lib/job.form.model.ts";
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
  test("no jobs: an empty state that says what a job is; with write access, New job and the example chips", () => {
    const out = view([]);
    expect(text(out)).toContain("No jobs yet");
    expect(text(out)).toContain("A job runs an agent on a schedule or in a loop");
    expect(out).toContain('href="#/jobs"');
    const started: unknown[] = [];
    const writable = renderToStaticMarkup(createElement(JobsView, { jobs: [], lastRun: runsOf({}), now: NOW, onStart: (f) => started.push(f) }));
    for (const x of EXAMPLE_JOBS) expect(writable).toContain(`>${x.title}</button>`);
    expect(text(writable)).toContain("New job");
  });
  test("a running job shows a live dot and how long it has run; an active one counts down to its next run and shows the last result", () => {
    const out = text(view([job("j1"), job("j2")], { j1: "running", j2: "ok" }));
    expect(out).toContain("Running now · 1h");
    expect(out).toContain("in 3h");
    expect(out).toMatch(/Last run: OK · /);
    expect(view([job("j1")], { j1: "running" })).toContain("motion-safe:animate-ping");
  });
  test("a 200-character brief wraps to 2 lines with the full text on hover; only the first few show", () => {
    const long = "Summarise the open issues and mail them ".repeat(6).slice(0, 200);
    const jobs = [job("j1", { brief: long }), ...[2, 3, 4, 5, 6, 7].map((n) => job(`j${n}`))];
    const out = view(jobs);
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/class="line-clamp-2 min-w-0[^"]*" title=/);
    expect(out).toContain("max-sm:min-h-11");
    expect(out).not.toContain(`Brief number ${JOBS_SHOWN + 1}`);
    expect(JOBS_SHOWN).toBe(5);
    expect(text(out)).toContain(`Show more (${jobs.length - JOBS_SHOWN} left)`);
    expect(text(out)).toContain("See all jobs");
  });
});
