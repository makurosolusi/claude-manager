import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HISTORY_SHOWN, HistoryRow, ShowMore } from "../src/web/components/job.history.tsx";
import { JobsFloatList } from "../src/web/components/jobs.float.list.tsx";
import { HeaderBadge } from "../src/web/components/workspace.float.shell.tsx";
import { jobsBadge, jobsInOrder, jobsMark, jobsWords } from "../src/web/lib/workspace.floats.ts";
import { doneOfRun } from "../src/web/components/job.form.tsx";
import { lastRunText, runNowBusy, RUNS_PAGE, type JobRun, type JobView } from "../src/web/lib/jobs.client.ts";

const NOW = Date.parse("2026-12-19T10:00:00Z"); // test-only clock
const job = (id: string, status: JobView["status"], nextDueAt?: string, extra: Partial<JobView> = {}): JobView => ({
  id, type: "schedule", agent: "coder", project: "/p", brief: `brief ${id}`, schedule: { every: 60, tz: "UTC" },
  caps: { maxRuns: 10, maxRuntimeMin: 30, usdPerDay: 1, failPause: 3 }, expiresAt: "2027-01-01T00:00:00Z", status, runs: 0, failStreak: 0,
  createdBy: "owner", createdAt: "", updatedAt: "", spentToday: 0, waitingForOk: false, ...(nextDueAt ? { nextDueAt } : {}), ...extra,
} as JobView);
const run = (jobId: string, status: JobRun["status"], endedAt?: string): JobRun => ({ id: `r-${jobId}`, jobId, n: 1, managerId: "m", startedAt: "2026-12-19T09:00:00Z", status, ...(endedAt ? { endedAt } : {}) });

describe("jobs panel rows", () => {
  test("active and paused only, active first, then by next run", () => {
    const rows = [job("j1", "paused"), job("j2", "active", "2026-12-19T12:00:00Z"), job("j3", "done"), job("j4", "active", "2026-12-19T11:00:00Z"), job("j5", "deleted")];
    expect(jobsInOrder(rows).map((j) => j.id)).toEqual(["j4", "j2", "j1"]);
  });
  test("render: status, last run, next run, last result, Pause on active and Resume on paused, link to the detail page", () => {
    const a = job("j2", "active", "2026-12-19T12:00:00Z", { lastResult: "all green" });
    const p = job("j1", "paused", undefined, { pauseReason: "owner" });
    const runs: Record<string, JobRun> = { j2: run("j2", "failed", "2026-12-19T09:30:00Z") };
    const html = renderToStaticMarkup(<JobsFloatList jobs={[a, p]} lastRun={(id) => runs[id]} now={NOW} busy={null} onAct={() => {}} />);
    expect(html).toContain("Pause job j2");
    expect(html).toContain("Resume job j1");
    expect(html).toContain("Last run: failed · ");
    expect(html).toContain("in 2h");
    expect(html).toContain("all green");
    expect(html).toContain("#/jobs/j2");
    expect(html).toContain("Active");
  });
  test("each active row has History and Run now, Send now for a telegram job, both 44px on phones; a paused one has no run button", () => {
    const t = job("j3", "active", "2026-12-19T12:00:00Z", { type: "telegram", agent: "" });
    const html = renderToStaticMarkup(<JobsFloatList jobs={[job("j2", "active", "2026-12-19T12:00:00Z"), t, job("j1", "paused")]} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} />);
    expect(html).toContain('aria-label="Run now: job j2"');
    expect(html).toContain('aria-label="Send now: job j3"');
    expect(html).not.toMatch(/(Run|Send) now: job j1/);
    expect(html.match(/>History</g)).toHaveLength(3);
    expect(html.match(/max-sm:min-h-11/g)!.length).toBeGreaterThanOrEqual(5);
    expect(html).toContain('aria-expanded="false"');
  });
  test("a history row shows the local time, duration and the summary, wrapping a long one with the full text on hover", () => {
    const long = `Report ${"x".repeat(400)}`;
    const r: JobRun = { ...run("j2", "ok", "2026-12-19T09:02:00Z"), summary: long };
    const html = renderToStaticMarkup(<ul><HistoryRow j={{ type: "schedule" }} r={r} now={NOW} /></ul>);
    expect(html).toContain(`title="${long}"`);
    expect(html).toContain("break-words");
    expect(html).toContain("min-w-0");
    expect(html).toContain("2m");
    const sent = renderToStaticMarkup(<ul><HistoryRow j={{ type: "telegram" }} r={{ ...r, summary: "sent to Telegram" }} now={NOW} /></ul>);
    expect(sent).toContain("Sent to Telegram");
    const failed = renderToStaticMarkup(<ul><HistoryRow j={{ type: "telegram" }} r={{ ...r, status: "failed", summary: "Telegram not paired" }} now={NOW} /></ul>);
    expect(failed).toContain("Telegram not paired");
    expect(failed).toContain("failed, ");
  });
  test("long histories page: the panel shows 5, the Jobs pages 20, with Show more (N left) as a 44px phone target", () => {
    expect(HISTORY_SHOWN).toBe(5);
    expect(RUNS_PAGE).toBe(20);
    const pages = { rows: [run("j2", "ok")], next: 7, left: 12, busy: false, problem: null, loadMore: async () => {} };
    const html = renderToStaticMarkup(<ShowMore pages={pages} />);
    expect(html).toContain("Show more (12 left)");
    expect(html).toContain("max-sm:min-h-11");
    expect(renderToStaticMarkup(<ShowMore pages={{ ...pages, next: undefined, left: 0 }} />)).not.toContain("Show more");
  });
  test("Send now says Sending… while out, then what happened: sent, or the reason it failed", () => {
    expect(runNowBusy({ type: "telegram" })).toBe("Sending…");
    expect(runNowBusy({ type: "schedule" })).toBe("Starting…");
    const tgJob = job("j3", "active", undefined, { type: "telegram", agent: "" });
    expect(doneOfRun({ job: { ...tgJob, lastRun: run("j3", "ok") }, ran: true })).toEqual({ job: { ...tgJob, lastRun: run("j3", "ok") }, how: "ran" });
    const failed = doneOfRun({ job: { ...tgJob, lastRun: { ...run("j3", "failed"), summary: "Telegram not paired" } }, ran: true });
    expect(failed.warning).toBe("Job j3 could not send: Telegram not paired");
    expect(doneOfRun({ job: tgJob, ran: false }).how).toBe("started");
  });
  test("the collapsed row line reads Last run: status · time", () => {
    expect(lastRunText(run("j2", "ok", "2026-12-19T09:02:00Z"), NOW)).toMatch(/^Last run: OK · \d{1,2}:\d{2}\s?[AP]M$/);
    expect(lastRunText(run("j2", "ok"), Date.parse("2026-12-25T10:00:00Z"))).toMatch(/^Last run: OK · Dec 19, /);
    expect(lastRunText(run("j2", "running"), NOW)).toBe("Running now");
  });
  test("says so when there are none", () => {
    expect(renderToStaticMarkup(<JobsFloatList jobs={[]} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} />)).toContain("No active or paused jobs.");
  });
});

describe("jobs badge", () => {
  const seen = Date.parse("2026-12-19T09:15:00Z");
  test("counts runs going now", () => {
    expect(jobsBadge([run("a", "running"), run("b", "running"), run("c", "ok", "2026-12-19T09:20:00Z"), undefined], seen)).toEqual({ running: 2, failed: false });
  });
  test("a failed or timed-out run after the last look marks red; one before it does not", () => {
    expect(jobsBadge([run("a", "failed", "2026-12-19T09:30:00Z")], seen).failed).toBe(true);
    expect(jobsBadge([run("a", "timeout", "2026-12-19T09:30:00Z")], seen).failed).toBe(true);
    expect(jobsBadge([run("a", "failed", "2026-12-19T09:10:00Z")], seen).failed).toBe(false);
    expect(jobsBadge([run("a", "skipped", "2026-12-19T09:30:00Z")], seen).failed).toBe(false);
  });
  test("a failed run with none running shows a red !; the name says it in words", () => {
    const html = renderToStaticMarkup(<HeaderBadge mark={jobsMark({ running: 0, failed: true })} />);
    expect(html).toContain('data-badge="danger"');
    expect(html).toContain(">!<");
    expect(jobsWords({ running: 2, failed: true })).toBe("Jobs: 2 running, last run failed");
    expect(jobsWords({ running: 0, failed: false })).toBe("Jobs: none running");
  });
});
