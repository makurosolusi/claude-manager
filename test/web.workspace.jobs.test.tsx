import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TAP } from "../src/web/components/card.actions.tsx";
import { HISTORY_SHOWN, HistoryRow, ShowMore } from "../src/web/components/job.history.tsx";
import { JobsFloatList } from "../src/web/components/jobs.float.list.tsx";
import { countdown, JobsLoadError, JobsLoading, spanText } from "../src/web/components/jobs.float.parts.tsx";
import { SHOW_MORE_PANEL } from "../src/web/components/show.more.tsx";
import { exampleJobs }from "../src/web/lib/job.form.model.ts";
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
    expect(html).toContain("Pause job Coder");
    expect(html).toContain("Resume job Coder");
    expect(html).not.toMatch(/job j\d/);
    expect(html).toContain("Last run: failed · ");
    expect(html).toContain("in 2h");
    expect(html).toContain("all green");
    expect(html).toContain("#/jobs/j2");
    expect(html).toContain("Active");
  });
  test("each active row has History and Run now, Send now for a telegram job, both 44px on phones; a paused one has no run button", () => {
    const t = job("j3", "active", "2026-12-19T12:00:00Z", { type: "telegram", agent: "" });
    const html = renderToStaticMarkup(<JobsFloatList jobs={[job("j2", "active", "2026-12-19T12:00:00Z"), t, job("j1", "paused")]} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} />);
    expect(html.match(/aria-label="(Run|Send) now: [^"]*"/g)).toEqual(['aria-label="Run now: job Coder"', 'aria-label="Send now: job &quot;brief j3&quot;"']);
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
    expect(failed.warning).toBe('"brief j3" could not send: Telegram not paired');
    expect(doneOfRun({ job: tgJob, ran: false }).how).toBe("started");
  });
  test("the collapsed row line reads Last run: status · time", () => {
    expect(lastRunText(run("j2", "ok", "2026-12-19T09:02:00Z"), NOW)).toMatch(/^Last run: OK · \d{2}:\d{2} · .+ ago$/);
    expect(lastRunText(run("j2", "ok"), Date.parse("2026-12-25T10:00:00Z"))).toMatch(/^Last run: OK · Dec 19, /);
    expect(lastRunText(run("j2", "running"), NOW)).toBe("Working now");
  });
  test("none: an empty state with New job and the example jobs as chips when the owner can write; a link to Jobs when not", () => {
    const read = renderToStaticMarkup(<JobsFloatList jobs={[]} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} />);
    expect(read).toContain("No jobs yet");
    expect(read).toContain('href="#/jobs"');
    expect(read).not.toContain('aria-label="Examples"');
    const write = renderToStaticMarkup(<JobsFloatList jobs={[]} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} onStart={() => {}} />);
    for (const x of exampleJobs())expect(write).toContain(`>${x.title}</button>`);
    expect(write).toContain(">New job</button>");
    const chip = write.split(`>${exampleJobs()[0]!.title}</button>`)[0]!.split("<button").at(-1)!;
    expect(chip).toContain(TAP); // 44px to a finger on phones, without growing the chip
  });
  test("a running job: the working picture and how long it has run; the next run counts down", () => {
    const a = job("j2", "active", "2026-12-19T11:20:00Z");
    const html = renderToStaticMarkup(<JobsFloatList jobs={[a]} lastRun={() => run("j2", "running")} now={NOW} busy={null} onAct={() => {}} />);
    expect(html).toContain("Working now · 1h");
    expect(html).toContain('data-act="run"');
    expect(html).toContain("lucide-timer");
    expect(html).toContain("in 1h 20m");
    expect(countdown("2026-12-19T09:00:00Z", NOW)).toBe("due now");
    expect(countdown(undefined, NOW)).toBe("—");
    expect(spanText(30_000)).toBe("under 1m");
    expect(spanText(45 * 60_000)).toBe("45m");
    expect(spanText((2 * 24 + 3) * 3_600_000)).toBe("2d 3h");
  });
  test("the panel shows 20 jobs, then Show more (N left)", () => {
    const jobs = Array.from({ length: 23 }, (_, i) => job(`j${i}`, "active", "2026-12-19T12:00:00Z"));
    const html = renderToStaticMarkup(<JobsFloatList jobs={jobs} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} />);
    expect(html.match(/data-job="/g)).toHaveLength(SHOW_MORE_PANEL);
    expect(html).toContain("Show more (3 left)");
  });
  test("a load error says why and offers Retry; loading shows a skeleton", () => {
    let retried = 0;
    const err = renderToStaticMarkup(<JobsLoadError message="offline" retry={() => retried++} />);
    expect(err).toContain('role="alert"');
    expect(err).toContain("Couldn&#x27;t load the jobs. Offline. Try again.");
    expect(err).toContain(">Retry</button>");
    expect(retried).toBe(0);
    const sk = renderToStaticMarkup(<JobsLoading />);
    expect(sk).toContain('aria-busy="true"');
    expect(sk).toContain("Loading jobs");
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
  test("a failure he dismissed under Needs you marks nothing here either", () => {
    expect(jobsBadge([run("a", "failed", "2026-12-19T09:30:00Z"), run("b", "running")], seen, false)).toEqual({ running: 1, failed: false });
  });
  test("a failed run with none running shows a red !; the name says it in words", () => {
    const html = renderToStaticMarkup(<HeaderBadge mark={jobsMark({ running: 0, failed: true })} />);
    expect(html).toContain('data-badge="danger"');
    expect(html).toContain(">!<");
    expect(jobsWords({ running: 2, failed: true })).toBe("Schedule: 2 running, last run failed");
    expect(jobsWords({ running: 0, failed: false })).toBe("Schedule: none running");
  });
});
