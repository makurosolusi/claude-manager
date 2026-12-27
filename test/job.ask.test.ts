import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobDetail, jobLine, jobNotice, whenLabel } from "../src/commands/job.format.ts";
import { keepAnswer, readAnswer } from "../src/jobs/job.answer.ts";
import { getRun, jobsDir, listRuns } from "../src/jobs/job.ledger.ts";
import {
  cancelRunNow, createJob, draftReady, editJob, expireJobs, finishRun, getJob, jobsFile, markSent, pauseJob, rebaseDue, resumeJob, runJobNow, saveDraft, startRun,
  type RunReport,
} from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = new Date("2026-12-27T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const HOUR = 60;
const ask: JobInput = { type: "ask", agent: "", project: "", brief: "find the 5 newest AI news", schedule: { at: "07:00", tz: "UTC" } };
const once: JobInput = { ...ask, schedule: { at: "09:00", on: "2026-12-28", tz: "UTC" } };
const draft: JobInput = { ...ask, draft: { missing: [], saved: false } };

async function run(id: string, start: Date, report: RunReport) {
  const r = await startRun(id, "", start);
  return finishRun(r.id, report, "system", start);
}

describe("create", () => {
  test("defaults for a light ask job, and the long run time for a project or the app", async () => {
    const j = await createJob({ ...ask, title: "AI news" }, "owner", T0);
    expect(j).toMatchObject({ type: "ask", agent: "", project: "", title: "AI news", deliver: "app", needs: [], status: "active", nextDueAt: "2026-12-28T07:00:00.000Z" });
    expect(j.caps).toMatchObject({ usdPerDay: 1, failPause: 3, maxRuntimeMin: 10 });
    expect((await createJob({ ...ask, needs: ["web"] }, "owner", T0)).caps.maxRuntimeMin).toBe(10);
    for (const needs of [["project"], ["app"]] as const) expect((await createJob({ ...ask, needs: [...needs] }, "owner", T0)).caps.maxRuntimeMin).toBe(30);
  });

  test("bad input names the field", async () => {
    const bad = (patch: Partial<JobInput>) => createJob({ ...ask, ...patch }, "owner", T0);
    const timed = (schedule: Partial<NonNullable<JobInput["schedule"]>>) => bad({ schedule: { at: "07:00", tz: "UTC", ...schedule } });
    await expect(bad({ agent: "coder" })).rejects.toThrow(/no agent, division or loop/);
    await expect(bad({ loop: { gapMin: 2 } })).rejects.toThrow(/no agent, division or loop/);
    await expect(bad({ title: "ab" })).rejects.toThrow(/title must be 3 to 60/);
    await expect(bad({ title: "x".repeat(61) })).rejects.toThrow(/title is 61/);
    await expect(bad({ deliver: "email" as never })).rejects.toThrow(/deliver/);
    await expect(bad({ needs: ["shell" as never] })).rejects.toThrow(/needs/);
    await expect(timed({ more: ["7:00"] })).rejects.toThrow(/schedule\.more/);
    await expect(timed({ more: ["08:00", "09:00", "10:00", "11:00", "12:00", "13:00"] })).rejects.toThrow(/schedule\.more has 6/);
    await expect(timed({ monthDay: 32 })).rejects.toThrow(/schedule\.monthDay/);
    await expect(timed({ monthDay: 1, days: [1] })).rejects.toThrow(/schedule\.monthDay/);
    await expect(timed({ on: "2026-02-30" })).rejects.toThrow(/schedule\.on/);
    await expect(timed({ on: "2026-12-28", more: ["08:00"] })).rejects.toThrow(/schedule\.on/);
    await expect(bad({ schedule: { every: 60, more: ["08:00"], tz: "UTC" } })).rejects.toThrow(/go with schedule\.at/);
    await expect(timed({ on: "2026-12-27", at: "09:00" })).rejects.toThrow(/already passed/);
    await expect(createJob({ ...ask, type: "schedule", agent: "coder", project: undefined as never }, "owner", T0)).rejects.toThrow(/project must be a folder path/);
  });

  test("other times are sorted without duplicates; other job types drop the new fields", async () => {
    const j = await createJob({ ...ask, schedule: { at: "07:00", more: ["17:00", "07:00", "12:00", "17:00"], tz: "UTC" } }, "owner", T0);
    expect(j.schedule).toEqual({ at: "07:00", more: ["12:00", "17:00"], tz: "UTC" });
    const old = await createJob({ type: "schedule", agent: "coder", project: "/work/a", brief: "x", title: "nope", schedule: { at: "07:00", more: ["17:00"], tz: "UTC" } }, "owner", T0);
    expect(old.schedule).toEqual({ at: "07:00", tz: "UTC" });
    expect(old.title).toBeUndefined();
    expect(old.caps).toMatchObject({ failPause: 2, maxRuntimeMin: 30 });
  });
});

describe("endless and one-time", () => {
  test("600 runs and a past expiry: stays active, starts and edits", async () => {
    const j = await createJob(ask, "owner", T0);
    const doc = await Bun.file(jobsFile()).json();
    Object.assign(doc.items[0], { runs: 600, expiresAt: at(-1).toISOString() });
    writeFileSync(jobsFile(), JSON.stringify(doc));
    expect(await expireJobs(T0)).toEqual([]);
    const after = await run(j.id, T0, { status: "ok" });
    expect(after.job).toMatchObject({ status: "active", runs: 601, nextDueAt: "2026-12-28T07:00:00.000Z" });
    await runJobNow(j.id, "owner", at(1));
    const edited = await editJob(j.id, { title: "Still here" }, "owner", at(2));
    expect(edited).toMatchObject({ title: "Still here", status: "active", runs: 601, expiresAt: at(-1).toISOString() });
    await pauseJob(j.id, "owner", "owner", at(3));
    expect((await resumeJob(j.id, "owner", at(4))).status).toBe("active");
  });

  test("a one-time job that fails twice is done, with both runs in the history", async () => {
    const j = await createJob(once, "owner", T0);
    const due = new Date("2026-12-28T09:00:00.000Z");
    expect(j.nextDueAt).toBe(due.toISOString());
    const first = await run(j.id, due, { status: "failed", retry: true });
    expect(first.job).toMatchObject({ status: "active", retryOf: first.run.id });
    const second = await run(j.id, new Date(due.getTime() + 5 * 60_000), { status: "failed", retry: true });
    expect(second.job.status).toBe("done");
    expect(second.job.nextDueAt).toBeUndefined();
    expect(listRuns(j.id).map((r) => r.status)).toEqual(["failed", "failed"]);
  });

  test("a one-time job leaves no next slot when it starts, also when paused before its report", async () => {
    const j = await createJob(once, "owner", T0);
    const r = await startRun(j.id, "", new Date("2026-12-28T09:00:00.000Z"));
    expect((await getJob(j.id)).nextDueAt).toBeUndefined();
    await pauseJob(j.id, "owner", "owner", at(24 * HOUR));
    expect((await finishRun(r.id, { status: "ok" }, "system", at(24 * HOUR))).job.status).toBe("done");
  });

  test("boot: an ask job up to 12 h late stays due, a one-time one however late, older ones move on", async () => {
    const daily = await createJob(ask, "owner", T0); // due 28th 07:00
    const single = await createJob(once, "owner", T0); // due 28th 09:00
    const old = await createJob({ type: "telegram", agent: "", project: "/work/a", brief: "hi", schedule: { at: "07:00", tz: "UTC" } }, "owner", T0);
    expect(await rebaseDue(new Date("2026-12-28T19:00:00.000Z"))).toBe(1); // only the telegram job
    expect((await getJob(daily.id)).nextDueAt).toBe("2026-12-28T07:00:00.000Z");
    expect((await getJob(old.id)).nextDueAt).toBe("2026-12-29T07:00:00.000Z");
    expect(await rebaseDue(new Date("2027-01-05T19:00:01.000Z"))).toBe(2);
    expect((await getJob(daily.id)).nextDueAt).toBe("2027-01-06T07:00:00.000Z");
    expect((await getJob(single.id)).nextDueAt).toBe("2026-12-28T09:00:00.000Z");
  });
});

describe("drafts", () => {
  test("a tried draft runs on request only and stays a draft, ok or failed", async () => {
    const j = await createJob(draft, "owner", T0);
    expect(j).toMatchObject({ status: "paused", pauseReason: "draft" });
    expect(j.nextDueAt).toBeUndefined();
    await expect(startRun(j.id, "", at(1))).rejects.toThrow(/only an active job/);
    for (const status of ["failed", "failed", "failed", "ok"] as const) {
      expect((await runJobNow(j.id, "owner", at(1))).nextDueAt).toBe(at(1).toISOString());
      const done = await run(j.id, at(1), { status, retry: true });
      expect(done.job).toMatchObject({ status: "paused", pauseReason: "draft", failStreak: 0 });
      expect(done.job.nextDueAt).toBeUndefined();
      expect(done.job.retryOf).toBeUndefined();
    }
    await expect(resumeJob(j.id, "owner", at(2))).rejects.toThrow(/save it first/);
  });

  test("a tried one-time draft is not done by its trial", async () => {
    const j = await createJob({ ...once, draft: { missing: [], saved: false } }, "owner", T0);
    await runJobNow(j.id, "owner", at(1));
    expect((await run(j.id, at(1), { status: "ok" })).job.status).toBe("paused");
    expect((await saveDraft(j.id, [], "owner", at(2))).nextDueAt).toBe("2026-12-28T09:00:00.000Z");
  });

  test("save waits for what is missing, then turns on; saving twice changes nothing", async () => {
    const j = await createJob(draft, "owner", T0);
    const waiting = await saveDraft(j.id, ["telegram"], "owner", at(1));
    expect(waiting).toMatchObject({ status: "paused", pauseReason: "draft", draft: { missing: ["telegram"], saved: true } });
    await expect(runJobNow(j.id, "owner", at(2))).rejects.toThrow(/waits for telegram/);
    await expect(resumeJob(j.id, "owner", at(2))).rejects.toThrow(/waits for telegram/);
    const on = await draftReady(j.id, at(3));
    expect(on).toMatchObject({ status: "active", nextDueAt: "2026-12-28T07:00:00.000Z" });
    expect(on.draft).toBeUndefined();
    expect(on.pauseReason).toBeUndefined();
    expect(await draftReady(j.id, at(4))).toEqual(on);
    expect(await saveDraft(j.id, [], "owner", at(4))).toEqual(on);
  });

  test("a tried draft is not turned on by the host, nor saved by a stranger", async () => {
    const j = await createJob(draft, "owner", T0);
    await expect(draftReady(j.id, T0)).rejects.toThrow(/not a saved draft/);
    await expect(saveDraft(j.id, [], "manager:m1", T0)).rejects.toThrow(/written by owner/);
    await expect(saveDraft(j.id, ["coffee" as never], "owner", T0)).rejects.toThrow(/draft\.missing/);
  });

  test("cancelling a pending trial stops it from ever running; a started or saved job is left alone", async () => {
    const j = await createJob(draft, "owner", T0);
    await runJobNow(j.id, "owner", at(1));
    const off = await cancelRunNow(j.id, "owner", at(2));
    expect(off.cancelled).toBe(true);
    expect(off.job.runNowAt).toBeUndefined();
    expect(off.job.nextDueAt).toBeUndefined();
    await expect(startRun(j.id, "", at(3))).rejects.toThrow(/only an active job runs/);
    expect((await cancelRunNow(j.id, "owner", at(3))).cancelled).toBe(false);
    const on = await createJob(ask, "owner", T0);
    await runJobNow(on.id, "owner", at(1));
    expect(await cancelRunNow(on.id, "owner", at(2))).toMatchObject({ cancelled: false, job: { runNowAt: at(1).toISOString() } });
    await expect(cancelRunNow(j.id, "manager:m1", at(2))).rejects.toThrow(/only the owner/);
  });

  test("an edit keeps a draft a draft and a pending trial pending", async () => {
    const j = await createJob(draft, "owner", T0);
    await runJobNow(j.id, "owner", at(1));
    const e = await editJob(j.id, { deliver: "telegram", needs: ["project"], project: "/work/a", schedule: { at: "08:00", tz: "UTC" } }, "owner", at(2));
    expect(e).toMatchObject({ status: "paused", pauseReason: "draft", draft: { saved: false }, deliver: "telegram", nextDueAt: at(1).toISOString(), runNowAt: at(1).toISOString() });
    expect(e.project).toEndWith("a");
    expect(e.caps.maxRuntimeMin).toBe(30);
  });
});

describe("edit", () => {
  test("title and schedule change; the next run follows the new timing; the type does not change", async () => {
    const j = await createJob(ask, "owner", T0);
    const e = await editJob(j.id, { title: "Morning news", schedule: { at: "07:00", monthDay: 31, tz: "UTC" } }, "owner", T0);
    expect(e).toMatchObject({ title: "Morning news", nextDueAt: "2026-12-31T07:00:00.000Z" });
    await expect(editJob(j.id, { type: "schedule", agent: "coder" }, "owner", T0)).rejects.toThrow(/of type ask/);
  });
});

describe("answers", () => {
  const dir = () => join(jobsDir(), "answers", "j1");

  test("finishRun keeps the answer masked, capped and private; markSent stores the result", async () => {
    const j = await createJob(ask, "owner", T0);
    const done = await run(j.id, T0, { status: "ok", answer: `password=hunter2secret ${"news ".repeat(1000)}` });
    expect(done.run.answer).toBe(true);
    const text = readAnswer(j.id, done.run.id)!;
    expect(text).toHaveLength(4000);
    expect(text).not.toContain("hunter2secret");
    if (process.platform !== "win32") expect(statSync(join(dir(), `${done.run.id}.txt`)).mode & 0o777).toBe(0o600);
    await markSent(done.run.id, "queued");
    expect(getRun(done.run.id)).toMatchObject({ answer: true, sent: "queued", status: "ok" });
    await expect(markSent("r999", "off")).rejects.toThrow(/not found/);
    const empty = await run(j.id, at(1), { status: "failed", answer: "  " });
    expect(empty.run.answer).toBeUndefined();
  });

  test("the newest 30 are kept and nothing else in the folder is touched", () => {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), "note.md"), "mine");
    for (let i = 1; i <= 33; i++) keepAnswer("j1", `r${i}`, `answer ${i}`);
    expect(readdirSync(dir())).toHaveLength(31);
    expect(readAnswer("j1", "r3")).toBeUndefined();
    expect(readAnswer("j1", "r4")).toBe("answer 4");
    expect(existsSync(join(dir(), "note.md"))).toBe(true);
  });

  test("a missing folder reads as nothing; an id that is not one is refused before any path", () => {
    expect(readAnswer("j7", "r1")).toBeUndefined();
    for (const [j, r] of [["../x", "r1"], ["j1", "../../r1"], ["j1", "r1/.."]] as const) {
      expect(() => readAnswer(j, r)).toThrow(/not a job and run id/);
      expect(() => keepAnswer(j, r, "x")).toThrow(/not a job and run id/);
    }
  });
});

describe("words", () => {
  test("lists, details and the notice show an ask job without agent, run limit or expiry", async () => {
    const j = await createJob({ ...ask, title: "AI news" }, "manager:m1", T0);
    expect(jobLine(j)).toContain("ask AI news");
    expect(jobLine(j)).not.toContain("0/20");
    expect(jobDetail(j)).toContain("project   Central");
    expect(jobDetail(j)).not.toMatch(/agent|expires|0\/20/);
    expect(jobNotice(j, "created", "central").body).not.toContain("runs,");
    expect(whenLabel({ schedule: { at: "17:00", more: ["07:00"], tz: "UTC" } })).toBe("daily 07:00, 17:00");
    expect(whenLabel({ schedule: { at: "07:00", monthDay: 1, tz: "UTC" } })).toBe("monthly on day 1 07:00");
    const one = await createJob(once, "manager:m1", T0);
    expect(whenLabel(one)).toBe("once 2026-12-28 09:00");
    expect(jobNotice(one, "created", "central").message).toContain("once on 2026-12-28 at 09:00");
  });
});
