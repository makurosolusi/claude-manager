import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { signalGroup } from "../machine/process.group.ts";
import type { Config } from "../config/config.store.ts";
import { appDir } from "../app.paths.ts";
import { finishRun, startRun } from "../jobs/job.store.ts";
import { isEndless, type Job, type JobRun } from "../jobs/job.types.ts";
import { CENTRAL_AGENT } from "./central.ts";
import { askPrompt } from "./job.light.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { resolveStartAgent } from "./manager.spawn.ts";

// One job run: its own host-owned, unattended manager session gets the brief as an app turn, reports with job_report,
// and is stopped afterwards. Never a wake turn into a manager the owner is attending, so the no-push rule always applies.

/** A loop's checkCmd is killed after this long. */
export const CHECK_TIMEOUT_MS = 120_000;
/** Exit code recorded for a checkCmd that hit the timeout (same as timeout(1)). */
export const CHECK_TIMEOUT_EXIT = 124;

export interface JobRunnerDeps {
  registry: Pick<ManagerRegistry, "list" | "start" | "send" | "forget" | "stopWhenQuiet">;
  log: (line: string) => void;
  /** Config for a job's `division` (resolves to the division's manager agent); without it a division job fails to start. */
  loadConfig?: () => Config | Promise<Config>;
  /** test-only: replaces the real shell run of a loop's checkCmd. */
  check?: (cmd: string, cwd: string) => Promise<{ exit: number; ms: number }>;
  /** The app's language setting, for an ask run's wake text; null when unset. */
  language?: () => string | null;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The app turn a run starts with; the run id is what `job_report` needs. */
export function jobWakeText(job: Job, run: JobRun, lastCheckExit?: number, now = new Date(), language: string | null = null): string {
  const head = `[claude-manager] Job ${job.id} run ${run.n}${isEndless(job) ? "" : `/${job.caps.maxRuns}`} (${job.type}). Unattended: never push, deploy or release.`;
  if (job.type === "ask") return [
    head,
    "Do this yourself:",
    askPrompt(job, now, language),
    `When it is done, call job_report with run ${run.id}, status ok or failed, a one-paragraph summary, and the whole result in \`answer\`.`,
  ].join("\n\n");
  return [
    head,
    `Delegate to ${job.agent}: ${job.brief}`,
    job.lastResult ? `Last result: ${job.lastResult}` : "",
    lastCheckExit !== undefined && lastCheckExit !== 0 ? `The check is still failing (exit ${lastCheckExit}).` : "",
    `When the worker reports, call job_report with run ${run.id}, status ok or failed and a one-paragraph summary.`,
  ].filter(Boolean).join(" ");
}

/**
 * Starts the run's own unattended session and sends it the brief. Throws when no session could start (cap, bad
 * project dir); a failure after the run was opened closes the run as failed and drops the session.
 */
export async function startJobRun(d: JobRunnerDeps, job: Job, lastCheckExit: number | undefined, now: Date): Promise<JobRun> {
  // registry.start() takes an agent, not a division: resolve it here the way host.dispatch does for `start { division }`.
  let agent: string | undefined;
  if (job.division) {
    if (!d.loadConfig) throw new CliError(`job ${job.id}: this host cannot resolve divisions`, 1, "conflict");
    agent = resolveStartAgent(await d.loadConfig(), { division: job.division, cwd: job.project });
  }
  let cwd = job.project;
  // A request that belongs to no project runs in Central's folder.
  if (job.type === "ask" && !cwd) {
    cwd = join(appDir(), "central");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    agent = CENTRAL_AGENT;
  }
  const rec = await d.registry.start({ cwd, separate: true, unattended: true, ...(agent ? { agent } : {}) });
  let run: JobRun;
  try {
    run = await startRun(job.id, rec.id, now);
  } catch (err) {
    await endSession(d, rec.id, true);
    throw err;
  }
  try {
    await d.registry.send(rec.id, jobWakeText(job, run, lastCheckExit, now, d.language?.() ?? null), crypto.randomUUID(), "app");
  } catch (err) {
    await finishRun(run.id, { status: "failed", summary: `the brief could not be sent: ${msg(err)}` }, "system", now);
    await endSession(d, rec.id, true);
    throw new CliError(`job ${job.id}: run ${run.id} could not send its brief to session ${rec.id}: ${msg(err)}`, 1, "conflict");
  }
  return run;
}

/** Ends a run's session: once it is quiet (it may still be finishing its last message), or at once with `now`. Never throws. */
export async function endSession(d: JobRunnerDeps, id: string, now: boolean): Promise<boolean> {
  try {
    const rec = d.registry.list().find((m) => m.id === id);
    if (!rec) return true;
    if (!now && rec.pid !== null && !(await d.registry.stopWhenQuiet(id, "owner"))) return false;
    await d.registry.forget(id);
    return true;
  } catch (err) {
    d.log(`job session ${id}: could not end it: ${msg(err)}`);
    return false;
  }
}

/**
 * How a checkCmd is run: `sh -c`, or on Windows `cmd.exe /d /s /c "<cmd>"` passed verbatim (cmd does not understand the
 * \" escaping a quoted argument would get; /s strips exactly the outer quotes added here). cmd /c reads one line only, so
 * the lines of a multi-line command are joined with `&`: run in order, the last one's exit code wins, as with sh.
 */
export function checkSpawn(cmd: string, platform: string = process.platform): { argv: string[]; opts: { windowsHide?: true; windowsVerbatimArguments?: true } } {
  const oneLine = () => cmd.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(" & ");
  return platform === "win32"
    ? { argv: ["cmd.exe", "/d", "/s", "/c", `"${oneLine()}"`], opts: { windowsHide: true, windowsVerbatimArguments: true } }
    : { argv: ["sh", "-c", cmd], opts: {} };
}

/** Runs a loop's checkCmd in the project (shell, 120 s limit); only the exit code and duration are kept. */
export async function runCheck(cmd: string, cwd: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<{ exit: number; ms: number }> {
  const t0 = Date.now();
  const { argv, opts } = checkSpawn(cmd);
  const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore", ...opts });
  let timedOut = false;
  // The whole tree on Windows (taskkill /T): cmd's children would outlive cmd. Unix: sh shares the host's group, so this ends sh.
  const timer = setTimeout(() => { timedOut = true; signalGroup(proc.pid, "SIGKILL"); }, timeoutMs);
  try {
    const code = await proc.exited;
    return { exit: timedOut ? CHECK_TIMEOUT_EXIT : code, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}
