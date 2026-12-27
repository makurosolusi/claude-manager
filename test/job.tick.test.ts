import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config/config.store.ts";
import { addDivision } from "../src/divisions/divisions.service.ts";
import { eventsPath } from "../src/events/events.log.ts";
import { getRun, listRuns } from "../src/jobs/job.ledger.ts";
import { createJob, finishRun, getJob, rebaseDue } from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { jobTick, type JobTickDeps } from "../src/host/job.tick.ts";
import { centralDir } from "../src/jobs/job.central.ts";
import { CliError } from "../src/cli.error.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const sched = (project = resolve("/work/a")): JobInput => ({ type: "schedule", agent: "researcher", project, brief: "summarise issues", schedule: { every: 15, tz: "UTC" } });
const loopJob = (checkCmd: string): JobInput => ({ type: "loop", agent: "coder", project: resolve("/work/a"), brief: "fix tests", loop: { checkCmd, gapMin: 5 } });
const events = () => readFileSync(eventsPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string });

/** A registry that records what the tick asks of it; no child is ever spawned. */
function harness(o: { paused?: boolean; spend?: Record<string, number>; check?: JobTickDeps["check"]; startFails?: Error } = {}) {
  const sessions: Array<{ id: string; pid: number | null; unattended?: boolean }> = [];
  const sent: Array<{ id: string; text: string; from?: string }> = [];
  const started: Array<Record<string, unknown>> = [];
  const notes: string[] = [];
  const announced: Array<{ title: string; body: string }> = [];
  let paused = o.paused ?? false;
  const registry = {
    list: () => sessions as never[],
    start: async (a: Record<string, unknown>) => {
      if (o.startFails) throw o.startFails;
      started.push(a);
      const rec = { id: `s${sessions.length + started.length}`, pid: 100, unattended: a.unattended === true };
      sessions.push(rec);
      return rec as never;
    },
    send: async (id: string, text: string, _uuid: string, from?: string) => void sent.push({ id, text, from }),
    forget: async (id: string) => void sessions.splice(0, sessions.length, ...sessions.filter((s) => s.id !== id)),
    stopWhenQuiet: async () => true,
  };
  let clock = T0;
  const deps: JobTickDeps = {
    registry, log: () => undefined, notify: (t) => void notes.push(t), announce: (title, body, dash) => void announced.push({ title, body, ...dash }), now: () => clock,
    budgetPaused: () => paused, sessionSpendUsd: (id) => o.spend?.[id] ?? null, ...(o.check ? { check: o.check } : {}),
    ownerText: () => { throw new Error("no telegram job in this test"); },
  };
  return {
    sent, started, notes, sessions, announced,
    tick: async (min: number, extra: Partial<JobTickDeps> = {}) => { clock = at(min); await jobTick({ ...deps, ...extra }); },
    setPaused: (v: boolean) => void (paused = v),
  };
}

describe("starting runs", () => {
  test("an ask job is never carried out as an agent job", async () => {
    await createJob({ type: "ask", agent: "", project: resolve("/work/a"), brief: "do it", title: "Ask job", deliver: "telegram", needs: ["project"], schedule: { every: 15, tz: "UTC" } }, "owner", T0);
    const h = harness();
    await h.tick(15);
    expect(h.sent[0]!.text).not.toContain("Delegate to");
  });

  test("a job's division starts that division's manager agent; a host without config fails the start", async () => {
    const config = addDivision(await loadConfig(), { id: "frontend", template: "frontend" }).config;
    await createJob({ ...sched(), division: "frontend" }, "owner", T0);
    const h = harness();
    await h.tick(15, { loadConfig: async () => config });
    expect(h.started).toEqual([{ cwd: resolve("/work/a"), separate: true, unattended: true, agent: "frontend-manager" }]);
    const bare = harness();
    await bare.tick(15);
    expect(bare.started).toHaveLength(0);
  });

  test("a due job starts its own unattended session and sends exactly one app turn with the run id", async () => {
    const j = await createJob(sched(), "owner", T0);
    const h = harness();
    await h.tick(14);
    expect(h.sent).toHaveLength(0);
    await h.tick(15);
    await h.tick(15);
    expect(h.started).toEqual([{ cwd: j.project, separate: true, unattended: true }]);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ id: h.sessions[0]!.id, from: "app" });
    expect(h.sent[0]!.text).toMatch(/Job j1 run 1\/20.*never push.*Delegate to researcher: summarise issues.*job_report with run r1/);
    expect(getRun("r1")).toMatchObject({ status: "running", managerId: h.sessions[0]!.id });
  });

  test("a manager's job runs at once and the owner is told once, before the first run, with its schedule, cap and how to pause it", async () => {
    await createJob({ ...sched(), type: "loop", schedule: undefined, loop: { gapMin: 5 } }, "manager:m1", T0);
    await createJob(sched(), "owner", T0);
    const h = harness();
    await h.tick(0);
    expect(h.started).toHaveLength(1); // the loop job is due now, no OK needed
    expect(h.announced).toHaveLength(1);
    expect(h.announced[0]!.title).toBe("A manager that is gone started job j1");
    expect(h.announced[0]).toMatchObject({ code: "job:j1:created", href: "#/jobs/j1", message: "A manager that is gone started a scheduled job: researcher, in a loop, 5m apart." });
    expect(h.announced[0]!.body).toContain("researcher: summarise issues");
    expect(h.announced[0]!.body).toContain("loop, gap 5m");
    expect(h.announced[0]!.body).toContain("$1 a day");
    expect(h.announced[0]!.body).toContain("#/jobs/j1");
    expect(h.announced[0]!.body).toContain("claude-manager jobs pause j1");
    await h.tick(1);
    expect(h.announced).toHaveLength(1); // told once
  });

  test("a due job whose last run is still running records a skipped run", async () => {
    await createJob(sched(), "owner", T0);
    const h = harness();
    await h.tick(15);
    await h.tick(30); // run 1 still running, slot 2 is due
    expect(h.sent).toHaveLength(1);
    expect(listRuns("j1").map((r) => r.status)).toEqual(["skipped", "running"]);
  });

  test("the third concurrent run waits for a free slot", async () => {
    for (const p of [resolve("/work/a"), resolve("/work/b"), resolve("/work/c")]) await createJob(sched(p), "owner", T0);
    const h = harness();
    await h.tick(15);
    expect(h.sent).toHaveLength(2);
    const waiting = (await Promise.all(["j1", "j2", "j3"].map(getJob))).filter((j) => j.runs === 0);
    expect(waiting).toHaveLength(1);
    await finishRun("r1", { status: "ok", summary: "done" }, `manager:${h.sessions[0]!.id}`, at(16));
    await h.tick(17);
    expect(h.sent).toHaveLength(3);
  });

  test("nothing starts while the global budget is paused, and it starts once lifted", async () => {
    await createJob(sched(), "owner", T0);
    const h = harness({ paused: true });
    await h.tick(15);
    expect(h.sent).toHaveLength(0);
    h.setPaused(false);
    await h.tick(16);
    expect(h.sent).toHaveLength(1);
  });

  test("a job past its daily spend is paused with reason budget", async () => {
    await createJob({ ...sched(), caps: { usdPerDay: 1 } }, "owner", T0);
    const h = harness({ spend: { s1: 1.2 } });
    await h.tick(15);
    await finishRun("r1", { status: "ok", summary: "done" }, "manager:s1", at(16));
    await h.tick(31);
    expect(await getJob("j1")).toMatchObject({ status: "paused", pauseReason: "budget", runs: 1 });
    expect(h.sent).toHaveLength(1);
    expect(h.notes).toContain("Job j1 paused (budget)");
  });

  test("a session that cannot start pauses the job (manager-missing); a manager cap is retried", async () => {
    await createJob(sched(), "owner", T0);
    await harness({ startFails: new CliError("manager cap reached (3)", 1, "conflict") }).tick(15);
    expect(await getJob("j1")).toMatchObject({ status: "active" });
    await harness({ startFails: new Error("no such dir") }).tick(16);
    expect(await getJob("j1")).toMatchObject({ status: "paused", pauseReason: "manager-missing" });
  });

  test("a host restart does not catch up a missed slot", async () => {
    await createJob(sched(), "owner", T0);
    expect(await rebaseDue(at(120))).toBe(1);
    const h = harness();
    await h.tick(120);
    expect(h.sent).toHaveLength(0);
    expect((await getJob("j1")).nextDueAt).toBe(at(135).toISOString());
  });
});

describe("closing runs", () => {
  test("a run past its time cap is a timeout; the second failure pauses the job and notifies", async () => {
    await createJob({ ...sched(), caps: { maxRuntimeMin: 20 } }, "owner", T0);
    const h = harness();
    await h.tick(15);
    await h.tick(34); // 19 min in
    expect(getRun("r1")!.status).toBe("running");
    await h.tick(35);
    expect(getRun("r1")).toMatchObject({ status: "timeout" });
    expect(h.sessions).toHaveLength(0);
    expect(await getJob("j1")).toMatchObject({ status: "active", failStreak: 1 });
    await h.tick(51);
    await h.tick(71);
    expect(await getJob("j1")).toMatchObject({ status: "paused", pauseReason: "errors", failStreak: 2 });
    expect(events().map((e) => e.kind)).toEqual(expect.arrayContaining(["job.failed", "job.paused"]));
    expect(h.notes).toEqual(expect.arrayContaining(["Job j1 run 1 timed out", "Job j1 paused (errors)"]));
  });

  test("a session that ended without reporting fails its run", async () => {
    await createJob(sched(), "owner", T0);
    const h = harness();
    await h.tick(15);
    h.sessions[0]!.pid = null;
    await h.tick(16);
    expect(getRun("r1")).toMatchObject({ status: "failed", summary: "the session ended without a report" });
  });

  test("a reported run's session is ended on the next tick", async () => {
    await createJob(sched(), "owner", T0);
    const h = harness();
    await h.tick(15);
    await finishRun("r1", { status: "ok", summary: "done" }, `manager:${h.sessions[0]!.id}`, at(16));
    expect(h.sessions).toHaveLength(1);
    await h.tick(17);
    expect(h.sessions).toHaveLength(0);
  });

  test("only the session a run started in can report it", async () => {
    await createJob(sched(), "owner", T0);
    const h = harness();
    await h.tick(15);
    await expect(finishRun("r1", { status: "ok", summary: "x" }, "manager:other", at(16))).rejects.toThrow(/belongs to another session/);
    expect(getRun("r1")!.status).toBe("running");
  });
});

describe("loop jobs", () => {
  test("a check that exits 0 after the run ends the job as done", async () => {
    await createJob(loopJob("true"), "owner", T0);
    const h = harness({ check: async () => ({ exit: 0, ms: 3 }) });
    await h.tick(0);
    await finishRun("r1", { status: "ok", summary: "fixed" }, `manager:${h.sessions[0]!.id}`, at(1));
    await h.tick(2);
    expect(await getJob("j1")).toMatchObject({ status: "done" });
    expect(getRun("r1")!.check).toEqual({ exit: 0, ms: 3 });
    expect(h.sent).toHaveLength(1);
  });

  test("a failing check makes the next run due after the gap, with the exit in its brief", async () => {
    await createJob(loopJob("false"), "owner", T0);
    const h = harness({ check: async () => ({ exit: 1, ms: 3 }) });
    await h.tick(0);
    await finishRun("r1", { status: "ok", summary: "tried" }, `manager:${h.sessions[0]!.id}`, at(1));
    await h.tick(2);
    expect(h.sent).toHaveLength(1);
    await h.tick(6); // gap of 5 min after the report at minute 1
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.text).toMatch(/Last result: tried.*check is still failing \(exit 1\).*run r2/);
  });
});

describe("a job without a project", () => {
  test("an agent task starts in Central's folder with the normal manager", async () => {
    await createJob(sched(""), "owner", T0);
    const h = harness();
    await h.tick(15);
    expect(h.started).toEqual([{ cwd: centralDir(), separate: true, unattended: true }]);
  });

  test("a loop's check command runs in that folder", async () => {
    await createJob({ ...loopJob("true"), project: "" }, "owner", T0);
    const ran: string[] = [];
    const h = harness({ check: async (_cmd, cwd) => { ran.push(cwd); return { exit: 1, ms: 3 }; } });
    await h.tick(0);
    await finishRun(listRuns("j1", 1)[0]!.id, { status: "ok", summary: "done" }, "system", at(1));
    await h.tick(10);
    expect(ran).toEqual([centralDir()]);
  });

  test("a Telegram message is sent", async () => {
    await createJob({ type: "telegram", agent: "", project: "", brief: "drink water", schedule: { every: 15, tz: "UTC" } }, "owner", T0);
    const texts: string[] = [];
    const h = harness();
    await h.tick(15, { ownerText: (text) => { texts.push(text); return "queued"; } });
    expect(texts).toEqual(["drink water"]);
  });
});
