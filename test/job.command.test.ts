import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { jobsCommand } from "../src/commands/job.command.ts";
import { daysLabel, localWhen, parseDays, parseDuration, whenLabel } from "../src/commands/job.format.ts";
import { CliError } from "../src/cli.error.ts";
import { createJob, finishRun, startRun } from "../src/jobs/job.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MGR_ID = "11111111-2222-4333-8444-555555555555"; // test-only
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
const ADD = ["add", "researcher", "--project", "/tmp/proj", "--brief", "say hi"];

test("--days reads names, ranges, lists and wrapping ranges; junk is a clear error", () => {
  expect(parseDays("mon-fri")).toEqual([1, 2, 3, 4, 5]);
  expect(parseDays("sat,sun")).toEqual([0, 6]);
  expect(parseDays("mon-wed,fri")).toEqual([1, 2, 3, 5]);
  expect(parseDays("fri-mon")).toEqual([0, 1, 5, 6]);
  expect(() => parseDays("funday")).toThrow(CliError);
  expect(daysLabel([1, 2, 3, 4, 5])).toBe("Mon-Fri");
  expect(daysLabel([0, 6])).toBe("Sun, Sat");
});

test("durations: 30m, 2h and 7d give minutes; anything else names the flag", () => {
  expect([parseDuration("30m", "--every"), parseDuration("2h", "--every"), parseDuration("7d", "--expires")]).toEqual([30, 120, 10_080]);
  expect(() => parseDuration("soon", "--expires")).toThrow("--expires");
  expect(() => parseDuration("0m", "--gap")).toThrow(CliError);
});

test("add --at with --days and --expires 7d stores them; list and show print readable lines", async () => {
  const out = await jobs(...ADD, "--at", "08:00", "--days", "mon-fri", "--expires", "3d", "--max-runs", "5");
  expect(out).toStartWith("Jobs: added j1 (active); it runs on the host's next tick and the owner is told");
  expect(await jobs("list", "--project", "/tmp/proj")).toMatch(/^j1\s+active\s+researcher\s+Mon-Fri 08:00\s+0\/5\s+next \d{4}-/);
  const shown = JSON.parse(await jobs("show", "j1", "--json")) as { schedule: { days: number[] }; caps: { maxRuns: number }; expiresAt: string };
  expect(shown.schedule.days).toEqual([1, 2, 3, 4, 5]);
  expect(shown.caps.maxRuns).toBe(5);
  expect(Date.parse(shown.expiresAt) - Date.now()).toBeGreaterThan(2.9 * 86_400_000);
  expect(Date.parse(shown.expiresAt) - Date.now()).toBeLessThan(3.1 * 86_400_000);
  expect(await jobs("show", "j1")).toContain("when      Mon-Fri 08:00");
});

test("add --every and --loop; a mix or nothing is refused", async () => {
  await jobs(...ADD, "--every", "2h");
  expect(whenLabel(JSON.parse(await jobs("show", "j1", "--json")))).toBe("every 2h");
  await jobs(...ADD, "--loop", "--check", "bun test", "--gap", "5m");
  expect(whenLabel(JSON.parse(await jobs("show", "j2", "--json")))).toBe("loop until `bun test` passes, gap 5m");
  await expect(jobsCommand.run([...ADD, "--every", "1h", "--at", "08:00"])).rejects.toThrow("pick one");
  await expect(jobsCommand.run([...ADD])).rejects.toThrow("pick one");
  await expect(jobsCommand.run([...ADD, "--loop", "--every", "1h"])).rejects.toThrow("not both");
  await expect(jobsCommand.run([...ADD, "--every", "5m"])).rejects.toThrow("schedule.every");
});

test("pause, resume, extend, runs and rm talk plainly; an unknown id is not_found", async () => {
  await jobs(...ADD, "--every", "1h");
  expect(await jobs("pause", "j1")).toBe("Jobs: paused j1");
  expect(await jobs("list", "--all")).toContain("paused (owner)");
  expect(await jobs("resume", "j1")).toBe("Jobs: resumed j1");
  expect(await jobs("extend", "j1", "--days", "2")).toMatch(/^Jobs: j1 now expires \d{4}-\d{2}-\d{2}/);
  expect(await jobs("runs", "j1")).toBe("No runs yet.");
  expect(await jobs("rm", "j1")).toBe("Jobs: removed j1");
  expect(await jobs("list", "--all")).toContain("No jobs here");
  const err = await Promise.resolve(jobsCommand.run(["show", "j9"])).catch((e: CliError) => e);
  expect(err).toMatchObject({ reason: "not_found" });
});

test("a manager's job starts at once, a manager cannot resume or check-command it, and the owner can pause then resume", async () => {
  process.env.CLAUDE_MANAGER_HOST_SESSION = MGR_ID;
  expect(await jobs(...ADD, "--every", "1h")).toContain("added j1 (active)");
  const err = await Promise.resolve(jobsCommand.run(["resume", "j1"])).catch((e: CliError) => e);
  expect(err).toMatchObject({ reason: "conflict" });
  expect(await jobs("list", "--all")).toMatch(/^j1\s+active\s/);
  expect(await jobs("list", "--all")).not.toContain("waiting for your OK");
  await expect(jobsCommand.run([...ADD, "--loop", "--check", "rm -rf x"])).rejects.toThrow("owner-only");
  delete process.env.CLAUDE_MANAGER_HOST_SESSION;
  expect(await jobs("pause", "j1")).toBe("Jobs: paused j1");
  expect(await jobs("resume", "j1")).toBe("Jobs: resumed j1");
});

test("list, show and runs print times in the job's zone with its label; a removed job keeps its history", async () => {
  const at = new Date("2026-12-19T11:00:00.000Z");
  await createJob({ type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "x", schedule: { at: "19:50", tz: "Asia/Makassar" } }, "owner", at);
  expect(await jobs("list", "--all")).toContain("next 2026-12-19 19:50 Asia/Makassar");
  const run = await startRun("j1", "m1", new Date("2026-12-19T11:50:00.000Z"));
  await finishRun(run.id, { status: "ok", summary: "ini test job" }, "system", new Date("2026-12-19T11:52:00.000Z"));
  const show = await jobs("show", "j1");
  expect(show).toContain("next run  2026-12-20 19:50 Asia/Makassar");
  expect(show).toContain("last run  ok, 2026-12-19 19:50 Asia/Makassar");
  expect(await jobs("rm", "j1")).toBe("Jobs: removed j1");
  const runs = await jobs("runs", "j1");
  expect(runs).toContain("Job j1 was removed; its history stays.");
  expect(runs).toContain("Times in Asia/Makassar");
  expect(runs).toMatch(/r1\s+#1\s+ok\s+2026-12-19 19:50\s+2m\s+-\s+ini test job/);
  const err = await Promise.resolve(jobsCommand.run(["runs", "j9"])).catch((e: CliError) => e);
  expect(err).toMatchObject({ reason: "not_found" });
});

test("an unknown time zone falls back to UTC and says so", () => {
  expect(localWhen("2026-12-19T11:50:00.000Z", "Asia/Makassar")).toBe("2026-12-19 19:50");
  expect(localWhen("2026-12-19T11:50:00.000Z", "Not/AZone")).toBe("2026-12-19 11:50 UTC");
  expect(localWhen(undefined, "UTC")).toBe("-");
});

test("a helper that only reads the store sees jobs created elsewhere", async () => {
  await createJob({ type: "schedule", agent: "coder", project: "/tmp/proj", brief: "x", schedule: { at: "07:30", tz: "UTC" } }, "owner");
  expect(await jobs("list", "--all", "--json")).toContain('"agent": "coder"');
});
