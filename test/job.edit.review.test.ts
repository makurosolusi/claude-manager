import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { eventsPath } from "../src/events/events.log.ts";
import { createJob, editJob, expireJobs, extendJob, getJob, jobsFile, pauseJob, rebaseDue, resumeJob, runJobNow, startRun, takeNotices } from "../src/jobs/job.store.ts";
import { isWaitingForOk } from "../src/jobs/job.types.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { useTempHome } from "./test.home.ts";

// Review fixes of the job edit and Run now: timing kept on a brief-only edit, no skip spam, renewal of an expired job,
// the Run now event and boot rebase, the manager's "needs OK" after runs, and the owner's check command kept.

useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const MGR = "manager:m1";
const sched: JobInput = { type: "schedule", agent: "researcher", project: "/work/a", brief: "summarise issues", schedule: { every: 60, tz: "UTC" } };
const kinds = () => { try { return readFileSync(eventsPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { kind: string }).kind); } catch { return []; } };

describe("edit timing", () => {
  test("a brief-only edit keeps the next run and a pending Run now", async () => {
    const j = await createJob(sched, "owner", T0);
    await runJobNow(j.id, "owner", at(10));
    const e = await editJob(j.id, { brief: "only the words change" }, "owner", at(20));
    expect(e.nextDueAt).toBe(at(10).toISOString());
    expect(e.runNowAt).toBe(at(10).toISOString());
    // The same schedule sent back counts as unchanged too.
    expect((await editJob(j.id, { schedule: { every: 60, tz: "UTC" } }, "owner", at(30))).nextDueAt).toBe(at(10).toISOString());
    // A different schedule drops the pending Run now and starts from the edit.
    const moved = await editJob(j.id, { schedule: { every: 30, tz: "UTC" } }, "owner", at(40));
    expect(moved.nextDueAt).toBe(at(70).toISOString());
    expect(moved.runNowAt).toBeUndefined();
  });

  test("schedule to loop while a run is open leaves the next run to that run's report (no skip spam)", async () => {
    const j = await createJob(sched, "owner", T0);
    await startRun(j.id, "s1", at(60));
    const e = await editJob(j.id, { type: "loop", loop: { gapMin: 2 } }, "owner", at(61));
    expect(e.type).toBe("loop");
    expect(e.nextDueAt).toBeUndefined();
  });

  test("an expired job is renewed by an edit with a future expiry: it comes back paused", async () => {
    const j = await createJob({ ...sched, expiresAt: at(30).toISOString() }, "owner", T0);
    await expireJobs(at(31));
    await expect(editJob(j.id, { brief: "x" }, "owner", at(32))).rejects.toThrow(/expiresAt must be a future/);
    const e = await editJob(j.id, { expiresAt: at(32 + 3 * 1440).toISOString() }, "owner", at(32));
    expect(e).toMatchObject({ status: "paused", pauseReason: "owner" });
    expect((await resumeJob(j.id, "owner", at(33))).status).toBe("active");
  });
});

describe("run now", () => {
  test("writes a job.run-now event, survives the boot rebase, and is cleared when the run starts or the job pauses", async () => {
    const j = await createJob(sched, "owner", T0);
    const other = await createJob(sched, "owner", T0);
    await runJobNow(j.id, "owner", at(5));
    expect(kinds()).toContain("job.run-now");
    // Host back at +2h: the missed slot of `other` moves on, the owner's Run now stays due.
    expect(await rebaseDue(at(120))).toBe(1);
    expect((await getJob(j.id)).nextDueAt).toBe(at(5).toISOString());
    expect(Date.parse((await getJob(other.id)).nextDueAt!)).toBeGreaterThan(at(120).getTime());
    await startRun(j.id, "s1", at(121));
    expect((await getJob(j.id)).runNowAt).toBeUndefined();
    await runJobNow(other.id, "owner", at(122));
    expect((await pauseJob(other.id, "owner", "owner", at(123))).runNowAt).toBeUndefined();
  });
});

describe("run now: no stale catch-up", () => {
  test("expire, extend, resume, then a host restart: the old Run now is gone and the missed slot moves on", async () => {
    const j = await createJob({ ...sched, expiresAt: at(30).toISOString() }, "owner", T0);
    await runJobNow(j.id, "owner", at(5));
    expect((await expireJobs(at(31)))[0]!.runNowAt).toBeUndefined();
    await extendJob(j.id, 3, "owner", at(32));
    const on = await resumeJob(j.id, "owner", at(33));
    expect(on.runNowAt).toBeUndefined();
    expect(on.nextDueAt).toBe(at(93).toISOString());
    expect(await rebaseDue(at(200))).toBe(1); // the slot is rebased, not fired as a catch-up
    expect(Date.parse((await getJob(j.id)).nextDueAt!)).toBeGreaterThan(at(200).getTime());
  });

  test("resume drops a Run now left on a job that was paused by hand", async () => {
    const j = await createJob(sched, "owner", T0);
    await runJobNow(j.id, "owner", at(5));
    await pauseJob(j.id, "owner", "owner", at(6));
    expect((await resumeJob(j.id, "owner", at(7))).runNowAt).toBeUndefined();
  });
});

describe("manager edits", () => {
  test("a manager's edit of a job that already ran applies at once and is flagged for the owner's notice", async () => {
    const j = await createJob(sched, MGR, T0);
    await takeNotices();
    await startRun(j.id, "s1", at(61));
    const e = await editJob(j.id, { brief: "tweak" }, MGR, at(62));
    expect(e).toMatchObject({ runs: 1, status: "active", brief: "tweak", notice: "edited" });
    expect(e.needsOk).toBeUndefined();
    expect(isWaitingForOk(e)).toBe(false);
    expect(kinds()).toContain("job.edited");
    const owned = await editJob(j.id, { brief: "owner tidy-up" }, "owner", at(63)); // the owner's edit leaves a pending notice as it is
    expect(owned.notice).toBe("edited");
    expect((await takeNotices()).map((n) => n.notice)).toEqual(["edited"]);
  });

  test("a manager's edit before its create was announced stays a create; a paused job stays paused", async () => {
    const j = await createJob(sched, MGR, T0);
    expect((await editJob(j.id, { brief: "tweak" }, MGR, at(1))).notice).toBe("created");
    await takeNotices();
    await pauseJob(j.id, "owner", "owner", at(2));
    expect(await editJob(j.id, { brief: "again" }, MGR, at(3))).toMatchObject({ status: "paused", pauseReason: "owner", notice: "edited" });
  });

  test("a job written by the older rule still waits for the owner, and a manager's edit does not approve it", async () => {
    const j = await createJob(sched, "owner", T0);
    const doc = JSON.parse(readFileSync(jobsFile(), "utf8"));
    Object.assign(doc.items[0], { createdBy: MGR, status: "paused", pauseReason: "owner" });
    delete doc.items[0].nextDueAt;
    writeFileSync(jobsFile(), JSON.stringify(doc));
    expect(isWaitingForOk(await getJob(j.id))).toBe(true);
    const e = await editJob(j.id, { brief: "tweak" }, MGR, at(1));
    expect(e).toMatchObject({ status: "paused" });
    expect(e.approvedAt).toBeUndefined();
    expect(isWaitingForOk(await resumeJob(j.id, "owner", at(2)))).toBe(false);
  });

  test("a manager's loop edit keeps the owner's check command, but cannot move it to another project or write one", async () => {
    const j = await createJob({ ...sched, type: "loop", schedule: undefined, loop: { gapMin: 2 } }, MGR, T0);
    await editJob(j.id, { loop: { checkCmd: "bun test", gapMin: 2 } }, "owner", at(1));
    const e = await editJob(j.id, { loop: { gapMin: 9 } }, MGR, at(2));
    expect(e.loop).toEqual({ gapMin: 9, checkCmd: "bun test" });
    expect((await editJob(j.id, { brief: "words only" }, MGR, at(3))).loop?.checkCmd).toBe("bun test");
    await expect(editJob(j.id, { project: "/work/b" }, MGR, at(4))).rejects.toThrow(/cannot move job .* check command is the owner's/);
    await expect(editJob(j.id, { loop: { checkCmd: "rm -rf x", gapMin: 2 } }, MGR, at(5))).rejects.toThrow(/checkCmd is owner-only/);
  });
});
