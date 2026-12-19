import { describe, expect, test } from "bun:test";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { inputOf, patchOf } from "../src/commands/job.command.ts";
import { jobDetail, jobLine } from "../src/commands/job.format.ts";
import { listRuns } from "../src/jobs/job.ledger.ts";
import { createJob, editJob, getJob } from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { jobTick, type JobTickDeps } from "../src/host/job.tick.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const tg = (brief = "ini test job"): JobInput => ({ type: "telegram", agent: "", project: resolve("/work/a"), brief, schedule: { every: 60, tz: "UTC" } });

/** A tick whose registry fails the test if a session is started or woken: a telegram job never uses one. */
function harness(result: ReturnType<JobTickDeps["ownerText"]> = "queued") {
  const texts: Array<{ text: string; dedupe: string }> = [];
  const notes: string[] = [];
  const wakes: string[] = [];
  const registry = {
    list: () => [] as never[],
    start: async () => { wakes.push("start"); throw new Error("a telegram job must not start a session"); },
    send: async () => void wakes.push("send"),
    forget: async () => undefined,
    stopWhenQuiet: async () => true,
  };
  const tick = (min: number) => jobTick({
    registry, log: () => undefined, notify: (t) => void notes.push(t), announce: () => undefined, budgetPaused: () => false, sessionSpendUsd: () => null,
    ownerText: (text, dedupe) => (texts.push({ text, dedupe }), result), now: () => at(min),
  });
  return { texts, notes, wakes, tick };
}

const flags = (args: string[]) => parseArgs({ args, allowPositionals: true, options: {
  every: { type: "string" }, at: { type: "string" }, days: { type: "string" }, tz: { type: "string" }, loop: { type: "boolean", default: false },
  check: { type: "string" }, gap: { type: "string" }, brief: { type: "string" }, telegram: { type: "string" }, project: { type: "string" }, division: { type: "string" },
  "max-runs": { type: "string" }, "max-runtime": { type: "string" }, "usd-per-day": { type: "string" }, "fail-pause": { type: "string" },
  expires: { type: "string" }, limit: { type: "string" }, json: { type: "boolean", default: false }, all: { type: "boolean", default: false },
} }).values;

describe("telegram jobs", () => {
  test("a due telegram job sends its text once, logs an ok run, moves its next run and wakes no manager", async () => {
    const j = await createJob(tg(), "owner", T0);
    expect(j).toMatchObject({ type: "telegram", agent: "", brief: "ini test job" });
    const h = harness();
    await h.tick(59);
    expect(h.texts).toHaveLength(0);
    await h.tick(60);
    await h.tick(60);
    expect(h.texts).toEqual([{ text: "ini test job", dedupe: "job:j1:r1" }]);
    expect(h.wakes).toEqual([]);
    const runs = listRuns("j1");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ n: 1, status: "ok", summary: "sent to Telegram", managerId: "" });
    expect(await getJob("j1")).toMatchObject({ status: "active", runs: 1, failStreak: 0, nextDueAt: at(120).toISOString() });
    await h.tick(120);
    expect(h.texts.map((t) => t.dedupe)).toEqual(["job:j1:r1", "job:j1:r2"]);
  });

  test("an unpaired Telegram fails the run with the reason, tells the owner, and pauses the job after the failure limit", async () => {
    await createJob(tg(), "owner", T0);
    const h = harness("off");
    await h.tick(60);
    expect(listRuns("j1")[0]).toMatchObject({ status: "failed", summary: "Telegram not paired" });
    expect(h.notes).toEqual(["Job j1 run 1 failed: Telegram not paired"]);
    await h.tick(120);
    expect(await getJob("j1")).toMatchObject({ status: "paused", pauseReason: "errors" });
    expect(h.notes.at(-1)).toBe("Job j1 paused (errors)");
    expect(h.wakes).toEqual([]);
  });

  test("its text is masked like a brief, and it takes no agent or division", async () => {
    const j = await createJob(tg("token ghp_abcdefghijklmnopqrstuvwxyz0123456789 here"), "owner", T0);
    expect(j.brief).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    await expect(createJob({ ...tg(), agent: "researcher" }, "owner", T0)).rejects.toThrow(/no agent or division/);
    await expect(createJob({ ...tg(), division: "frontend" }, "owner", T0)).rejects.toThrow(/no agent or division/);
    await expect(createJob({ ...tg(), schedule: undefined }, "owner", T0)).rejects.toThrow(/needs a schedule/);
  });

  test("jobs add --telegram builds a telegram job and refuses an agent's flags; edit changes its text and keeps it a telegram job", async () => {
    const input = inputOf(undefined, flags(["--telegram", "ini test job", "--every", "60m", "--max-runs", "5", "--tz", "UTC"]), "", T0);
    expect(input).toMatchObject({ type: "telegram", agent: "", brief: "ini test job", schedule: { every: 60, tz: "UTC" }, caps: { maxRuns: 5 } });
    expect(() => inputOf("researcher", flags(["--telegram", "x", "--every", "60m"]), "", T0)).toThrow(/runs no agent; drop "researcher"/);
    expect(() => inputOf(undefined, flags(["--telegram", "x", "--every", "60m", "--brief", "y", "--usd-per-day", "2"]), "", T0)).toThrow(/drop --brief, --usd-per-day/);
    expect(() => inputOf(undefined, flags(["--telegram", "x"]), "", T0)).toThrow(/pick one/);
    const j = await createJob(input, "owner", T0);
    const edited = await editJob(j.id, patchOf(j, flags(["--telegram", "halo", "--at", "08:00"]), T0), "owner", T0);
    expect(edited).toMatchObject({ type: "telegram", brief: "halo", schedule: { at: "08:00", tz: "UTC" } });
    const other = await createJob({ type: "schedule", agent: "researcher", project: resolve("/work/a"), brief: "b", schedule: { every: 60, tz: "UTC" } }, "owner", T0);
    expect(() => patchOf(other, flags(["--telegram", "x"]), T0)).toThrow(/telegram job/);
  });

  test("jobs list and show name the text, not an agent", async () => {
    const j = await createJob(tg(), "owner", T0);
    expect(jobLine(j)).toContain('telegram "ini test job"');
    expect(jobDetail(j)).toContain("text      ini test job");
    expect(jobDetail(j)).not.toMatch(/^agent/m);
  });
});
