import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getRun, listRuns } from "../src/jobs/job.ledger.ts";
import { createJob, finishRun, getJob, rebaseDue, runJobNow } from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { jobTick, type JobTickDeps } from "../src/host/job.tick.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const job = (caps: JobInput["caps"] = {}): JobInput => ({ type: "schedule", agent: "researcher", project: resolve("/work/a"), brief: "summarise issues", schedule: { every: 120, tz: "UTC" }, caps });
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Call = { name: string; error?: string };
const lines = (calls: Call[]) => calls.flatMap((c, i) => [
  { type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name: c.name, input: {} }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, is_error: !!c.error, content: c.error ?? "ok" }] } },
]).map((l) => JSON.stringify(l)).join("\n");

function transcript(session: string, main: Call[], worker?: Call[]) {
  const dir = join(home.claude, "projects", "-work-a");
  mkdirSync(join(dir, session, "subagents"), { recursive: true });
  writeFileSync(join(dir, `${session}.jsonl`), lines(main));
  if (worker) writeFileSync(join(dir, session, "subagents", "agent-a1.jsonl"), lines(worker));
}

interface Session { id: string; pid: number | null; unattended: boolean; [k: string]: unknown }

function harness(o: { spend?: Record<string, number> } = {}) {
  const sessions: Session[] = [];
  const sent: string[] = [];
  const notes: string[] = [];
  let count = 0;
  let paused = false;
  let clock = T0;
  const registry = {
    list: () => sessions as never[],
    start: async () => {
      const rec = { id: uuid(++count), pid: 100 as number | null, unattended: true };
      sessions.push(rec);
      return rec as never;
    },
    send: async (_id: string, text: string) => void sent.push(text),
    forget: async (id: string) => void sessions.splice(0, sessions.length, ...sessions.filter((s) => s.id !== id)),
    stopWhenQuiet: async () => true,
  };
  const deps: JobTickDeps = {
    registry, log: () => undefined, notify: (t) => void notes.push(t), announce: () => undefined, now: () => clock,
    budgetPaused: () => paused, sessionSpendUsd: (id) => o.spend?.[id] ?? null,
    ownerText: () => { throw new Error("no telegram job in this test"); },
  };
  return {
    sent, notes, sessions,
    tick: async (min: number) => { clock = at(min); await jobTick(deps); },
    setPaused: (v: boolean) => void (paused = v),
    /** The child of the newest session is gone, with the reads and writes its transcript holds. */
    die: (calls: Call[] = [{ name: "Read" }], extra: Record<string, unknown> = { exit: { reason: "crash" } }, worker?: Call[]) => {
      const s = sessions.at(-1)!;
      transcript(s.id, calls, worker);
      Object.assign(s, { pid: null, ...extra });
    },
  };
}

const failOnce = async (h: ReturnType<typeof harness>, ...die: Parameters<ReturnType<typeof harness>["die"]>) => {
  await h.tick(120);
  h.die(...die);
  await h.tick(121);
};

describe("one automatic retry", () => {
  test("a run that changed nothing is tried again after 5 minutes, without telling the owner", async () => {
    await createJob(job(), "owner", T0);
    const h = harness();
    await failOnce(h, [{ name: "Read" }, { name: "Agent" }], { exit: { reason: "crash" } }, [{ name: "Grep" }]);
    expect(getRun("r1")).toMatchObject({ status: "failed" });
    expect(h.notes).toEqual([]);
    expect(await getJob("j1")).toMatchObject({ failStreak: 0, nextDueAt: at(126).toISOString() });
    expect((await getJob("j1")).lastRunId).toBeUndefined(); // nothing for Needs you to show
    await h.tick(125);
    expect(h.sent).toHaveLength(1);
    await h.tick(126);
    expect(h.sent).toHaveLength(2);
    await finishRun("r2", { status: "ok", summary: "all done" }, `manager:${h.sessions.at(-1)!.id}`, at(127));
    expect(getRun("r2")).toMatchObject({ status: "ok", summary: "Second try: all done", retryOf: "r1" });
    expect(await getJob("j1")).toMatchObject({ failStreak: 0, lastRunId: "r2" });
    expect(h.notes).toEqual([]);
  });

  test("two failures give one report that says it was tried twice", async () => {
    await createJob(job(), "owner", T0);
    const h = harness();
    await failOnce(h);
    await h.tick(126);
    h.die();
    await h.tick(127);
    expect(h.notes).toEqual(["Job j1 run 2 failed (tried twice)"]);
    expect(getRun("r2")!.summary).toBe("Tried twice: the session ended without a report");
    expect(await getJob("j1")).toMatchObject({ status: "active", failStreak: 1, lastRunId: "r2" });
    await h.tick(133);
    expect(h.sent).toHaveLength(2);
  });

  test("a turn that failed on the API's side and left the session idle is retried once the wait is over", async () => {
    await createJob(job(), "owner", T0);
    const h = harness();
    await h.tick(120);
    transcript(h.sessions[0]!.id, [{ name: "Read" }]);
    Object.assign(h.sessions[0]!, { status: "needs_you", lastTurnOk: false, lastError: { class: "network", next: "owner", at: at(121).toISOString() } });
    await h.tick(125);
    expect(getRun("r1")!.status).toBe("running");
    await h.tick(126);
    expect(getRun("r1")!.status).toBe("failed");
    expect(h.sessions).toHaveLength(0);
    expect(await getJob("j1")).toMatchObject({ failStreak: 0, nextDueAt: at(131).toISOString() });
  });

  const refused = "claude-manager: blocked by the rules";
  const never: Array<[string, Parameters<ReturnType<typeof harness>["die"]>]> = [
    ["edited a file", [[{ name: "Edit" }]]],
    ["ran a shell command", [[{ name: "Bash" }]]],
    ["had a helper edit a file", [[{ name: "Agent" }], { exit: { reason: "crash" } }, [{ name: "Write" }]]],
    ["handed off to a helper with no transcript", [[{ name: "Agent" }]]],
    ["was stopped by the owner", [[{ name: "Read" }], { exit: { reason: "owner" } }]],
    ["was refused by the rules", [[{ name: "Read", error: refused }]]],
    ["hit the spending limit", [[{ name: "Read" }], { exit: { reason: "budget" } }]],
    ["failed on a refused request", [[{ name: "Read" }], { exit: { reason: "crash" }, lastError: { class: "api" } }]],
  ];
  for (const [what, die] of never) {
    test(`a run that ${what} is not retried`, async () => {
      await createJob(job(), "owner", T0);
      const h = harness();
      await failOnce(h, ...die);
      expect(h.notes).toEqual(["Job j1 run 1 failed"]);
      expect(await getJob("j1")).toMatchObject({ failStreak: 1, lastRunId: "r1", nextDueAt: at(241).toISOString() });
    });
  }

  test("a run with no transcript, or over its time, is not retried", async () => {
    await createJob(job({ maxRuntimeMin: 10 }), "owner", T0);
    const h = harness();
    await h.tick(120);
    transcript(h.sessions[0]!.id, [{ name: "Read" }]);
    await h.tick(130);
    expect(getRun("r1")!.status).toBe("timeout");
    expect(await getJob("j1")).toMatchObject({ failStreak: 1, lastRunId: "r1" });
    await h.tick(250);
    Object.assign(h.sessions.at(-1)!, { pid: null, exit: { reason: "crash" } });
    await h.tick(251);
    expect(h.notes).toContain("Job j1 run 2 failed");
    expect(listRuns("j1")).toHaveLength(2);
  });

  test("the run limit holds: the last allowed run is reported at once", async () => {
    await createJob(job({ maxRuns: 1 }), "owner", T0);
    const h = harness();
    await failOnce(h);
    expect(h.notes).toEqual(["Job j1 run 1 failed"]);
    expect(await getJob("j1")).toMatchObject({ status: "done", lastRunId: "r1" });
  });

  test("the daily limit holds for the retry, and the failure then shows", async () => {
    await createJob(job({ usdPerDay: 1 }), "owner", T0);
    const h = harness({ spend: { [uuid(1)]: 1.5 } });
    await failOnce(h);
    await h.tick(126);
    expect(h.sent).toHaveLength(1);
    expect(await getJob("j1")).toMatchObject({ status: "paused", pauseReason: "budget", failStreak: 1, lastRunId: "r1" });
  });

  test("a paused budget holds the retry until it is lifted", async () => {
    await createJob(job(), "owner", T0);
    const h = harness();
    await failOnce(h);
    h.setPaused(true);
    await h.tick(130);
    expect(h.sent).toHaveLength(1);
    h.setPaused(false);
    await h.tick(131);
    expect(h.sent).toHaveLength(2);
  });

  test("a host restart between failure and retry keeps one retry, not none or two", async () => {
    await createJob(job(), "owner", T0);
    await failOnce(harness());
    await rebaseDue(at(200));
    const h = harness();
    await h.tick(200);
    await h.tick(201);
    expect(h.sent).toHaveLength(1);
    expect(listRuns("j1").map((r) => r.retryOf)).toEqual(["r1", undefined]);
  });

  test("Run now while a retry waits is a fresh run, not a second try", async () => {
    await createJob(job(), "owner", T0);
    const h = harness();
    await failOnce(h);
    await runJobNow("j1", "owner", at(122));
    await h.tick(122);
    expect(getRun("r2")!.retryOf).toBeUndefined();
  });
});
