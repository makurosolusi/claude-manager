import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { jobsCommand } from "../src/commands/job.command.ts";
import { CliError } from "../src/cli.error.ts";
import { createJob, editJob, finishRun, getJob, pauseJob, runJobNow, startRun } from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import "../src/server/api.routes.ts"; // loads the API modules in their own order (jobs.api alone hits an import cycle)
import { jobsModule as mod } from "../src/server/jobs.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z"); // a Wednesday
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const MGR = "manager:m1";
const sched: JobInput = { type: "schedule", agent: "researcher", project: "/work/a", brief: "summarise issues", schedule: { every: 60, tz: "UTC" } };

describe("store: edit", () => {
  test("an owner's edit keeps id, counters and author, and a new schedule moves the next run", async () => {
    const j = await createJob(sched, "owner", T0);
    const run = await startRun(j.id, "s1", at(60));
    await finishRun(run.id, { status: "failed" }, "system", at(61));
    const e = await editJob(j.id, { brief: "new brief", schedule: { at: "09:00", days: [1, 2, 3, 4, 5], tz: "UTC" } }, "owner", at(90));
    expect(e).toMatchObject({ id: "j1", status: "active", brief: "new brief", runs: 1, failStreak: 1, createdBy: "owner", createdAt: T0.toISOString(), lastRunId: run.id });
    expect(e.nextDueAt).toBe("2026-12-03T09:00:00.000Z"); // Thursday 09:00 UTC, worked out from the edit time
    expect(e.updatedAt).toBe(at(90).toISOString());
  });

  test("the create rules still hold: caps above the ceilings, a short interval, max runs below runs used", async () => {
    const j = await createJob(sched, "owner", T0);
    await expect(editJob(j.id, { caps: { maxRuns: 501 } }, "owner", T0)).rejects.toThrow(/caps\.maxRuns is 501; the maximum is 500/);
    await expect(editJob(j.id, { caps: { usdPerDay: 0 } }, "owner", T0)).rejects.toThrow(/caps\.usdPerDay must be above 0/);
    await expect(editJob(j.id, { schedule: { every: 5, tz: "UTC" } }, "owner", T0)).rejects.toThrow(/schedule\.every/);
    await startRun(j.id, "s1", at(60));
    await expect(editJob(j.id, { caps: { maxRuns: 1 } }, "owner", at(61))).rejects.toThrow(/already run 1 times; set at least 2/);
    // Caps merge per field: one change keeps the others.
    expect((await editJob(j.id, { caps: { failPause: 5 } }, "owner", at(62))).caps).toEqual({ maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 5 });
  });

  test("a manager edits only its own job, the edit applies at once within the caps, and it cannot add a check command", async () => {
    const own = await createJob(sched, "owner", T0);
    await expect(editJob(own.id, { brief: "x" }, MGR, T0)).rejects.toThrow(/cannot edit job j1: it was written by owner/);
    const mine = await createJob(sched, MGR, T0);
    const e = await editJob(mine.id, { brief: "changed" }, MGR, at(2));
    expect(e).toMatchObject({ status: "active", brief: "changed", nextDueAt: mine.nextDueAt });
    await expect(editJob(mine.id, { caps: { usdPerDay: 1000 } }, MGR, at(2))).rejects.toThrow(/caps\.usdPerDay/);
    await expect(editJob(mine.id, { schedule: { every: 5, tz: "UTC" } }, MGR, at(2))).rejects.toThrow(/at least 15/);
    await expect(editJob(mine.id, { type: "loop", loop: { checkCmd: "rm -rf x", gapMin: 2 } }, MGR, at(3))).rejects.toThrow(/checkCmd is owner-only/);
  });

  test("schedule to loop starts now; a paused job stays paused with no next run", async () => {
    const j = await createJob(sched, "owner", T0);
    expect((await editJob(j.id, { type: "loop", loop: { gapMin: 3 } }, "owner", at(5))).nextDueAt).toBe(at(5).toISOString());
    await pauseJob(j.id, "owner", "owner", at(6));
    const p = await editJob(j.id, { type: "schedule", schedule: { every: 30, tz: "UTC" } }, "owner", at(7));
    expect(p).toMatchObject({ status: "paused", pauseReason: "owner" });
    expect(p.nextDueAt).toBeUndefined();
  });
});

describe("store: run now", () => {
  test("makes an active job due now; the tick does the rest", async () => {
    const j = await createJob(sched, "owner", T0);
    expect((await runJobNow(j.id, "owner", at(3))).nextDueAt).toBe(at(3).toISOString());
  });

  test("refuses while a run is open (a conflict), for a manager, a paused job, or used-up runs", async () => {
    const j = await createJob({ ...sched, caps: { maxRuns: 2 } }, "owner", T0);
    const run = await startRun(j.id, "s1", at(60));
    const err = await runJobNow(j.id, "owner", at(61)).catch((e: CliError) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err).toMatchObject({ reason: "conflict", message: expect.stringContaining("already running (run 1") });
    await finishRun(run.id, { status: "ok" }, "system", at(62));
    await expect(runJobNow(j.id, MGR, at(63))).rejects.toThrow(/only the owner/);
    await startRun(j.id, "s2", at(64));
    await finishRun((await getJob(j.id)).lastRunId!, { status: "ok" }, "system", at(65));
    await expect(runJobNow(j.id, "owner", at(66))).rejects.toThrow(/is done/); // the second run used the last one
    const p = await createJob(sched, "owner", T0);
    await pauseJob(p.id, "owner", "owner", T0);
    await expect(runJobNow(p.id, "owner", at(1))).rejects.toThrow(/is paused; resume it first/);
  });
});

describe("API", () => {
  const PORT = 5761;
  const BASE = `http://127.0.0.1:${PORT}`;
  const TOKEN = "t".repeat(64); // test-only token
  const RW: WriteSession = { readOnly: false, token: TOKEN };
  const RO: WriteSession = { readOnly: true, token: null };
  const send = (method: string, path: string, body?: unknown, session = RW) =>
    mod.write(new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), undefined as never, path, session, PORT);
  const body = { type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "b", schedule: { at: "09:00", tz: "UTC" } };

  test("PATCH and run are write routes", () => {
    expect(mod.isWrite("PATCH", "/api/jobs/j1")).toBe(true);
    expect(mod.isWrite("POST", "/api/jobs/j1/run")).toBe(true);
    expect(mod.isWrite("PATCH", "/api/jobs")).toBe(false);
  });

  test("PATCH edits (200), validates like create (400), 404 for an unknown job, 403 when read-only", async () => {
    await send("POST", "/api/jobs", body);
    const ok = await send("PATCH", "/api/jobs/j1", { brief: "edited", caps: { maxRuns: 7 } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { job: { brief: string; caps: { maxRuns: number; usdPerDay: number } } }).job).toMatchObject({ brief: "edited", caps: { maxRuns: 7, usdPerDay: 1 } });
    const bad = await send("PATCH", "/api/jobs/j1", { caps: { usdPerDay: 1000 } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("caps.usdPerDay");
    expect((await send("PATCH", "/api/jobs/j9", { brief: "x" })).status).toBe(404);
    expect((await send("PATCH", "/api/jobs/j1", { brief: "x" }, RO)).status).toBe(403);
    expect((await getJob("j1")).brief).toBe("edited");
  });

  test("run is 200 for an active job and 409 while a run is open", async () => {
    await send("POST", "/api/jobs", body);
    expect((await send("POST", "/api/jobs/j1/run", {})).status).toBe(200);
    await startRun("j1", "s1");
    const busy = await send("POST", "/api/jobs/j1/run", {});
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: string }).error).toContain("already running");
  });
});

describe("CLI", () => {
  // The owner's terminal: no agent-session env (this suite may itself run inside an agent session).
  const ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"];
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => { saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])); for (const k of ENV_KEYS) delete process.env[k]; });
  afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  async function jobs(...args: string[]): Promise<string> {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await jobsCommand.run(args)).toBe(0);
      return log.mock.calls.map((c) => String(c[0])).join("\n");
    } finally {
      log.mockRestore();
    }
  }

  test("edit changes only the flags given; run queues it; nothing to change is an error", async () => {
    await jobs("add", "researcher", "--project", "/tmp/proj", "--every", "1h", "--brief", "say hi", "--max-runs", "5");
    expect(await jobs("edit", "j1", "--at", "08:00", "--days", "mon-fri", "--usd-per-day", "2")).toBe("Jobs: edited j1 (active); the owner is told");
    const j = await getJob("j1");
    expect(j.schedule).toMatchObject({ at: "08:00", days: [1, 2, 3, 4, 5] });
    expect(j.caps).toMatchObject({ maxRuns: 5, usdPerDay: 2 });
    expect(j.brief).toBe("say hi");
    expect(await jobs("run", "j1")).toBe("Jobs: j1 runs once the host is running"); // no host in tests: it stays due
    await expect(jobsCommand.run(["edit", "j1"])).rejects.toThrow("needs something to change");
    await expect(jobsCommand.run(["edit", "j1", "--max-runs", "900"])).rejects.toThrow("caps.maxRuns");
  });

  test("a manager's run now and edit of the owner's job are conflicts", async () => {
    await jobs("add", "researcher", "--project", "/tmp/proj", "--every", "1h", "--brief", "say hi");
    process.env.CLAUDE_MANAGER_HOST_SESSION = "11111111-2222-4333-8444-555555555555"; // test-only
    expect(await Promise.resolve(jobsCommand.run(["run", "j1"])).catch((e: CliError) => e)).toMatchObject({ reason: "conflict" });
    expect(await Promise.resolve(jobsCommand.run(["edit", "j1", "--brief", "x"])).catch((e: CliError) => e)).toMatchObject({ reason: "conflict" });
  });
});
