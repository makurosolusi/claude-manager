import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JobsFloatList } from "../src/web/components/jobs.float.list.tsx";
import { jobsLabel } from "../src/web/components/jobs.float.tsx";
import { TriggerBadge } from "../src/web/components/workspace.float.shell.tsx";
import { jobsBadge, jobsInOrder } from "../src/web/lib/workspace.floats.ts";
import type { JobRun, JobView } from "../src/web/lib/jobs.client.ts";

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
    expect(html).toContain("Last run failed");
    expect(html).toContain("in 2h");
    expect(html).toContain("all green");
    expect(html).toContain("#/jobs/j2");
    expect(html).toContain("Active");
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
  test("the red dot renders with its words; the name says it too", () => {
    const html = renderToStaticMarkup(<TriggerBadge count={1} tone="info" danger dangerText="A run failed" />);
    expect(html).toContain("data-failed");
    expect(html).toContain("A run failed");
    expect(jobsLabel({ running: 2, failed: true })).toBe("Jobs, 2 running, a run failed");
    expect(jobsLabel({ running: 0, failed: false })).toBe("Jobs");
  });
});
