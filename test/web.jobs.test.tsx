import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataTable } from "../src/web/components/data.table.tsx";
import { jobColumns } from "../src/web/components/job.row.tsx";
import { NO_RUNS, runColumns } from "../src/web/components/job.runs.tsx";
import { EMPTY_FORM, fmtNext, jobBody, runTook, spendText, statusOf, type JobRun, type JobView } from "../src/web/lib/jobs.client.ts";
import { NO_JOBS } from "../src/web/pages/jobs.page.tsx";

const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const job = (over: Partial<JobView> = {}): JobView => ({
  id: "j1", type: "schedule", agent: "researcher", project: "/work/acme/app", brief: "summarise issues", schedule: { at: "09:00", days: [1, 2, 3, 4, 5], tz: "UTC" },
  caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: "2026-12-09T10:00:00.000Z", status: "active", runs: 3, failStreak: 0,
  nextDueAt: "2026-12-02T13:00:00.000Z", createdBy: "owner", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", spentToday: 0.4, waitingForOk: false, ...over,
});
const table = (rows: JobView[], canWrite = true) =>
  renderToStaticMarkup(createElement(DataTable<JobView>, { label: "Jobs", rows, columns: jobColumns(canWrite, () => {}), rowKey: (j) => j.id, empty: NO_JOBS }));

test("status chips say what the job is doing, and why it is paused", () => {
  expect(statusOf(job())).toEqual({ text: "Active", tone: "success" });
  expect(statusOf(job({ status: "paused", pauseReason: "owner" }))).toEqual({ text: "paused", tone: "neutral" });
  expect(statusOf(job({ status: "paused", pauseReason: "errors" }))).toEqual({ text: "paused: errors", tone: "danger" });
  expect(statusOf(job({ status: "paused", pauseReason: "budget" })).text).toBe("paused: budget");
  expect(statusOf(job({ status: "paused", pauseReason: "manager-missing" })).text).toBe("paused: no manager");
  expect(statusOf(job({ status: "done" })).text).toBe("Done");
  expect(statusOf(job({ status: "expired" })).text).toBe("Expired");
  expect(statusOf(job({ status: "paused", pauseReason: "owner", waitingForOk: true, createdBy: "manager:abc" }))).toEqual({ text: "Waiting for your OK", tone: "warning" });
});

test("the table shows the agent, type and schedule, project, next run, last result, spend against the cap and status", () => {
  const html = table([job({ lastResult: "3 new issues" }), job({ id: "j2", status: "paused", pauseReason: "errors", type: "loop", schedule: undefined, loop: { checkCmd: "bun test", gapMin: 5 }, nextDueAt: undefined })]);
  for (const h of ["Job", "Project", "Next run", "Last result", "Spend today", "Status"]) expect(html).toContain(h);
  expect(html).toContain("researcher");
  expect(html).toContain("Schedule: Mon-Fri 09:00");
  expect(html).toContain("Loop until `bun test` passes, gap 5m");
  expect(html).toContain("acme/app");
  expect(html).toContain("3 new issues");
  expect(html).toContain("$0.40 of $1");
  expect(html).toContain("Active");
  expect(html).toContain("paused: errors");
  expect(html).toContain("data-avatar"); // the agent's face
});

test("a manager's new job shows Waiting for your OK with a Resume button for the owner, none for a reader", () => {
  const waiting = job({ status: "paused", pauseReason: "owner", waitingForOk: true, createdBy: "manager:abc" });
  expect(table([waiting])).toMatch(/Waiting for your OK[\s\S]*>Resume</);
  expect(table([waiting], false)).toContain("Waiting for your OK");
  expect(table([waiting], false)).not.toMatch(/>Resume</);
});

test("the row menu has a 44px tap target on phones", () => {
  expect(table([job()])).toContain("max-sm:size-11");
});

test("empty state says what jobs are for", () => {
  expect(table([])).toContain("No jobs. Schedule an agent");
});

test("next run reads relative; spend text shows the cap", () => {
  expect(fmtNext("2026-12-02T10:30:00.000Z", NOW)).toBe("in 30m");
  expect(fmtNext("2026-12-02T15:00:00.000Z", NOW)).toBe("in 5h");
  expect(fmtNext("2026-12-04T10:00:00.000Z", NOW)).toBe("in 2d");
  expect(fmtNext("2026-12-02T09:00:00.000Z", NOW)).toBe("due");
  expect(fmtNext(undefined, NOW)).toBe("—");
  expect(spendText({ spentToday: 0, caps: { maxRuns: 1, maxRuntimeMin: 1, usdPerDay: 2.5, failPause: 1 } })).toBe("$0.00 of $2.5");
});

test("the run history shows status, duration, cost, summary and the session link", () => {
  const run = (over: Partial<JobRun>): JobRun => ({ id: "r1", jobId: "j1", n: 1, managerId: "m-1", startedAt: "2026-12-02T09:00:00.000Z", endedAt: "2026-12-02T09:12:00.000Z", status: "ok", summary: "all green", costUsd: 0.31, ...over });
  const html = renderToStaticMarkup(createElement(DataTable<JobRun>, { label: "Runs", rows: [run({}), run({ id: "r2", n: 2, status: "timeout", endedAt: undefined, summary: undefined, costUsd: undefined, managerId: "" })], columns: runColumns, rowKey: (r) => r.id, empty: NO_RUNS }));
  for (const t of ["OK", "Timed out", "all green", "$0.31", "12m", 'href="#/sessions/m-1"']) expect(html).toContain(t);
  expect(runTook({ ...run({}), status: "running", endedAt: undefined })).toBe("running");
  expect(renderToStaticMarkup(createElement(DataTable<JobRun>, { label: "Runs", rows: [], columns: runColumns, rowKey: (r) => r.id, empty: NO_RUNS }))).toContain("No runs yet");
});

test("the form turns presets into the schedule the API takes", () => {
  const body = (over: object) => jobBody({ ...EMPTY_FORM, agent: "researcher", project: "/p", brief: "b", ...over }, NOW) as { schedule?: unknown; loop?: unknown; caps: unknown; expiresAt: string };
  expect(body({ preset: "daily", at: "09:00" }).schedule).toEqual({ at: "09:00" });
  expect(body({ preset: "weekdays", at: "08:30" }).schedule).toEqual({ at: "08:30", days: [1, 2, 3, 4, 5] });
  expect(body({ preset: "hours", hours: "3" }).schedule).toEqual({ every: 180 });
  expect(body({ preset: "custom", everyMin: "45" }).schedule).toEqual({ every: 45 });
  expect(body({ preset: "custom", everyMin: "", at: "07:00", days: [0, 6] }).schedule).toEqual({ at: "07:00", days: [0, 6] });
  const loop = body({ type: "loop", checkCmd: " bun test ", gap: "10" });
  expect(loop.loop).toEqual({ checkCmd: "bun test", gapMin: 10 });
  expect(loop.schedule).toBeUndefined();
  expect(body({ type: "loop" }).loop).toEqual({ gapMin: 5 });
  expect(loop.caps).toEqual({ maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 });
  expect(loop.expiresAt).toBe(new Date(NOW + 7 * 86_400_000).toISOString());
});
