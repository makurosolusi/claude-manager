import { describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { eventsPath } from "../src/events/events.log.ts";
import { appendRun, getRun, ledgerPath, listRuns, runningRuns } from "../src/jobs/job.ledger.ts";
import { DEFAULT_CAPS, MAX_JOBS_PER_MANAGER } from "../src/jobs/job.limits.ts";
import {
  completeJob, createJob, expireJobs, extendJob, finishRun, getJob, listJobs, pauseJob, removeJob, resumeJob, skipRun, startRun, takeNotices,
} from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const sched: JobInput = { type: "schedule", agent: "researcher", project: "/work/a", brief: "summarise issues", schedule: { every: 60, tz: "UTC" } };
const loop: JobInput = { type: "loop", agent: "coder", project: "/work/a", brief: "fix tests", loop: { checkCmd: "bun test", gapMin: 2 } };
const events = () => { try { return readFileSync(eventsPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; text: string }); } catch { return []; } };

describe("create and validate", () => {
  test("applies the defaults and schedules the first run", async () => {
    const j = await createJob(sched, "owner", T0);
    expect(j).toMatchObject({ id: "j1", status: "active", runs: 0, failStreak: 0, caps: DEFAULT_CAPS, nextDueAt: at(60).toISOString(), createdBy: "owner" });
    expect(j.expiresAt).toBe("2026-12-09T10:00:00.000Z");
    expect((await createJob(loop, "owner", T0)).nextDueAt).toBe(T0.toISOString()); // a loop starts now
  });

  test("a cap above its ceiling names the field", async () => {
    await expect(createJob({ ...sched, caps: { maxRuns: 501 } }, "owner", T0)).rejects.toThrow(/caps\.maxRuns is 501; the maximum is 500/);
    await expect(createJob({ ...sched, caps: { maxRuntimeMin: 241 } }, "owner", T0)).rejects.toThrow(/caps\.maxRuntimeMin/);
    await expect(createJob({ ...sched, caps: { usdPerDay: 1000 } }, "owner", T0)).rejects.toThrow(/caps\.usdPerDay/);
    await expect(createJob({ ...sched, caps: { failPause: 11 } }, "owner", T0)).rejects.toThrow(/caps\.failPause/);
    await expect(createJob({ ...sched, caps: { maxRuns: 0 } }, "owner", T0)).rejects.toThrow(/caps\.maxRuns must be/);
  });

  test("every below 15 minutes, a bad time, zone, brief or expiry is refused", async () => {
    await expect(createJob({ ...sched, schedule: { every: 10, tz: "UTC" } }, "owner", T0)).rejects.toThrow(/schedule\.every must be .* at least 15/);
    await expect(createJob({ ...sched, schedule: { at: "8am", tz: "UTC" } }, "owner", T0)).rejects.toThrow(/schedule\.at/);
    await expect(createJob({ ...sched, schedule: { every: 30, at: "08:00", tz: "UTC" } }, "owner", T0)).rejects.toThrow(/exactly one/);
    await expect(createJob({ ...sched, schedule: { every: 30, tz: "Mars/Base" } }, "owner", T0)).rejects.toThrow(/schedule\.tz/);
    await expect(createJob({ ...sched, brief: " " }, "owner", T0)).rejects.toThrow(/brief is required/);
    await expect(createJob({ ...sched, brief: "x".repeat(2001) }, "owner", T0)).rejects.toThrow(/limit is 2000/);
    await expect(createJob({ ...sched, expiresAt: at(-1).toISOString() }, "owner", T0)).rejects.toThrow(/future/);
    await expect(createJob({ ...sched, expiresAt: "2027-12-02T00:00:00Z" }, "owner", T0)).rejects.toThrow(/90 days/);
    await expect(createJob({ ...sched }, "bob", T0)).rejects.toThrow(/invalid actor/);
    await expect(createJob({ ...loop, loop: { gapMin: 0 } }, "owner", T0)).rejects.toThrow(/loop\.gapMin/);
  });

  test("a manager's job starts at once and is flagged for the owner's notice; a manager cannot set checkCmd or resume", async () => {
    const j = await createJob({ ...sched }, "manager:m1", T0);
    expect(j).toMatchObject({ status: "active", createdBy: "manager:m1", notice: "created", nextDueAt: at(60).toISOString() });
    expect(j.pauseReason).toBeUndefined();
    await expect(createJob(loop, "manager:m1", T0)).rejects.toThrow(/checkCmd is owner-only/);
    expect((await createJob({ ...loop, loop: { gapMin: 3 } }, "manager:m1", T0)).loop).toEqual({ gapMin: 3 });
    await expect(resumeJob(j.id, "manager:m1", T0)).rejects.toThrow(/only the owner/);
    expect((await createJob(sched, "owner", T0)).notice).toBeUndefined();
  });

  test("a manager keeps the per-manager job limit and the caps; every create is logged", async () => {
    for (let i = 0; i < MAX_JOBS_PER_MANAGER; i++) await createJob(sched, "manager:m1", T0);
    await expect(createJob(sched, "manager:m1", T0)).rejects.toThrow(/limit is 10/);
    await createJob(sched, "manager:m2", T0); // the limit is per manager
    await expect(createJob({ ...sched, caps: { usdPerDay: 1000 } }, "manager:m2", T0)).rejects.toThrow(/caps\.usdPerDay/);
    await expect(createJob({ ...sched, schedule: { every: 5, tz: "UTC" } }, "manager:m2", T0)).rejects.toThrow(/at least 15/);
    const made = events().filter((e) => e.kind === "job.created");
    expect(made).toHaveLength(MAX_JOBS_PER_MANAGER + 1);
    expect(made[0]!.text).toBe("Job j1 (researcher) created by manager:m1");
  });

  test("takeNotices returns each manager job once and clears the flag", async () => {
    await createJob(sched, "owner", T0);
    const m = await createJob(sched, "manager:m1", T0);
    expect((await takeNotices()).map((n) => [n.job.id, n.notice])).toEqual([[m.id, "created"]]);
    expect(await takeNotices()).toEqual([]);
    expect((await getJob(m.id)).notice).toBeUndefined();
  });

  test("masks secrets in the brief", async () => {
    const j = await createJob({ ...sched, brief: `use sk-ant-api03-${"A1b2C3d4".repeat(6)} now` }, "owner", T0);
    expect(j.brief).not.toContain("A1b2C3d4");
  });
});

describe("list, pause, extend, delete, expire", () => {
  test("lists newest first, paginates, filters by status and hides deleted", async () => {
    for (let i = 0; i < 3; i++) await createJob(sched, "owner", T0);
    await removeJob("j2", "owner", T0);
    const page = await listJobs({ limit: 1 });
    expect(page.items.map((j) => j.id)).toEqual(["j3"]);
    expect((await listJobs({ limit: 5, before: page.next })).items.map((j) => j.id)).toEqual(["j1"]);
    expect((await listJobs({ status: "deleted" })).items.map((j) => j.id)).toEqual(["j2"]);
    await expect(getJob("j2")).rejects.toThrow(/not found/);
  });

  const foldsCase = statSync(import.meta.path.toUpperCase(), { throwIfNoEntry: false }) !== undefined;

  test.skipIf(!foldsCase)("a job is listed for both spellings of its folder, not for another folder", async () => {
    const first = join(home.home, "Projects", "app");
    const other = join(home.home, "other");
    for (const dir of [first, other]) mkdirSync(dir, { recursive: true });
    const j = await createJob({ ...sched, project: first }, "owner", T0);
    expect((await listJobs({ project: join(home.home, "projects", "app") })).items.map((x) => x.id)).toEqual([j.id]);
    expect((await listJobs({ project: other })).items).toEqual([]);
  });

  test("a manager deletes only its own job", async () => {
    const mine = await createJob(sched, "manager:m1", T0);
    const theirs = await createJob(sched, "owner", T0);
    await expect(removeJob(theirs.id, "manager:m1", T0)).rejects.toThrow(/written by owner/);
    expect((await removeJob(mine.id, "manager:m1", T0)).status).toBe("deleted");
  });

  test("pause records the reason and an event; resume clears the streak", async () => {
    const j = await createJob(sched, "owner", T0);
    expect(await pauseJob(j.id, "owner", "owner", T0)).toMatchObject({ status: "paused", pauseReason: "owner" });
    await expect(pauseJob(j.id, "owner", "owner", T0)).rejects.toThrow(/only an active job/);
    expect(events().map((e) => e.kind)).toEqual(["job.created", "job.paused"]);
    expect(await resumeJob(j.id, "owner", at(1))).toMatchObject({ status: "active", failStreak: 0 });
  });

  test("expiry moves active and paused jobs to expired once, with an event; extend brings one back paused", async () => {
    const a = await createJob(sched, "owner", T0);
    const p = await createJob(sched, "manager:m1", T0);
    expect(await expireJobs(at(60))).toEqual([]);
    const later = new Date("2026-12-10T00:00:00Z");
    expect((await expireJobs(later)).map((j) => j.id)).toEqual([a.id, p.id]);
    expect(await expireJobs(later)).toEqual([]);
    expect(events().filter((e) => e.kind === "job.expired")).toHaveLength(2);
    await expect(resumeJob(a.id, "owner", later)).rejects.toThrow(/only a paused job/);
    const back = await extendJob(a.id, 7, "owner", later);
    expect(back).toMatchObject({ status: "paused", pauseReason: "owner", expiresAt: "2026-12-17T00:00:00.000Z" });
    await expect(extendJob(a.id, 91, "owner", later)).rejects.toThrow(/1 to 90/);
    await expect(extendJob(a.id, 7, "manager:m1", later)).rejects.toThrow(/only the owner/);
  });
});

describe("runs", () => {
  test("start, report ok: counters, next slot, lastResult and events", async () => {
    const j = await createJob(sched, "owner", T0);
    const run = await startRun(j.id, "m1", at(60));
    expect(run).toMatchObject({ id: "r1", n: 1, status: "running", managerId: "m1" });
    expect((await getJob(j.id)).nextDueAt).toBe(at(120).toISOString());
    const { run: done, job } = await finishRun(run.id, { status: "ok", summary: "all   good\nfound 3 issues", costUsd: 0.12 }, "manager:m1", at(70));
    expect(done).toMatchObject({ status: "ok", summary: "all good found 3 issues", costUsd: 0.12, endedAt: at(70).toISOString() });
    expect(job).toMatchObject({ runs: 1, failStreak: 0, lastRunId: "r1", lastResult: "all good found 3 issues", status: "active", nextDueAt: at(130).toISOString() });
    expect(events().map((e) => e.text).slice(1)).toEqual(["Job j1 (researcher) run 1/20 finished"]);
    expect(getRun("r1")?.status).toBe("ok");
    expect(runningRuns()).toEqual([]);
  });

  test("a report for an unknown run, or a second report, is rejected", async () => {
    const j = await createJob(sched, "owner", T0);
    await expect(finishRun("r99", { status: "ok" }, "manager:m1", T0)).rejects.toThrow(/run r99 not found/);
    const run = await startRun(j.id, "m1", T0);
    await finishRun(run.id, { status: "ok" }, "manager:m1", T0);
    await expect(finishRun(run.id, { status: "failed" }, "manager:m1", T0)).rejects.toThrow(/already closed as ok/);
    expect((await getJob(j.id)).failStreak).toBe(0);
  });

  test("failures add to the streak and pause at failPause; ok resets it", async () => {
    const j = await createJob(sched, "owner", T0);
    const fail = async (n: number, status: "failed" | "timeout" | "ok") => (await finishRun((await startRun(j.id, "m1", at(n))).id, { status, summary: "x" }, "system", at(n + 1))).job;
    expect((await fail(1, "failed")).failStreak).toBe(1);
    expect((await fail(2, "ok")).failStreak).toBe(0);
    await fail(3, "timeout");
    const paused = await fail(4, "failed");
    expect(paused).toMatchObject({ status: "paused", pauseReason: "errors", failStreak: 2 });
    expect(paused.nextDueAt).toBeUndefined();
    expect(events().map((e) => e.kind)).toEqual(["job.created", "job.failed", "job.finished", "job.failed", "job.failed", "job.paused"]);
    await expect(startRun(j.id, "m1", at(9))).rejects.toThrow(/is paused/);
    expect(await resumeJob(j.id, "owner", at(10))).toMatchObject({ status: "active", failStreak: 0 });
  });

  test("the last allowed run ends the job as done", async () => {
    const j = await createJob({ ...sched, caps: { maxRuns: 1 } }, "owner", T0);
    const { job } = await finishRun((await startRun(j.id, "m1", T0)).id, { status: "ok" }, "manager:m1", at(1));
    expect(job.status).toBe("done");
    expect(events().map((e) => e.kind)).toEqual(["job.created", "job.finished", "job.done"]);
  });

  test("a loop waits gapMin after the run, and completeJob ends it", async () => {
    const j = await createJob(loop, "owner", T0);
    const run = await startRun(j.id, "m1", T0);
    expect((await getJob(j.id)).nextDueAt).toBeUndefined();
    expect((await finishRun(run.id, { status: "ok", check: { exit: 1, ms: 40 } }, "system", at(5))).job.nextDueAt).toBe(at(7).toISOString());
    expect(getRun(run.id)?.check).toEqual({ exit: 1, ms: 40 });
    expect(await completeJob(j.id, at(8))).toMatchObject({ status: "done" });
    expect(events().at(-1)?.kind).toBe("job.done");
  });

  test("skipRun records a skipped run and moves a schedule on without counting a run", async () => {
    const j = await createJob(sched, "owner", T0);
    const s = await skipRun(j.id, at(61));
    expect(s).toMatchObject({ status: "skipped", n: 0 });
    expect(await getJob(j.id)).toMatchObject({ runs: 0, nextDueAt: at(121).toISOString() });
  });

  test("a run for a deleted job or past maxRuns is refused", async () => {
    const j = await createJob({ ...sched, caps: { maxRuns: 1 } }, "owner", T0);
    await startRun(j.id, "m1", T0);
    await expect(startRun(j.id, "m1", T0)).rejects.toThrow(/used its 1 runs/);
    await removeJob(j.id, "owner", T0);
    await expect(startRun(j.id, "m1", T0)).rejects.toThrow(/not found/);
  });
});

describe("ledger", () => {
  const line = (id: string, over: Record<string, unknown> = {}) => ({ id, jobId: "j1", n: 1, managerId: "m", startedAt: T0.toISOString(), status: "running" as const, ...over });

  test("appends and tails newest first, one entry per run with its latest state", async () => {
    await appendRun(line("r1"));
    await appendRun(line("r2"));
    await appendRun(line("r1", { status: "ok", endedAt: at(1).toISOString() }));
    await appendRun(line("r3", { jobId: "j2" }));
    expect(listRuns("j1").map((r) => [r.id, r.status])).toEqual([["r1", "ok"], ["r2", "running"]]);
    expect(listRuns("j1", 1).map((r) => r.id)).toEqual(["r1"]);
    expect(runningRuns().map((r) => r.id)).toEqual(["r3", "r2"]);
  });

  test("a corrupt line is skipped with a logged warning, not swallowed", async () => {
    await appendRun(line("r1"));
    appendFileSync(ledgerPath(), "{not json\n");
    await appendRun(line("r2"));
    const warn = spyOn(console, "error").mockImplementation(() => {});
    // spyOn on an already-spied console.error hands back the same spy with every call it recorded so far (Bun 1.4.2),
    // so a call logged earlier in the process (CI saw 6) would count here; this test only counts what listRuns logs.
    warn.mockClear();
    try {
      expect(listRuns("j1").map((r) => r.id)).toEqual(["r2", "r1"]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("unreadable line");
    } finally {
      warn.mockRestore();
    }
  });
});
