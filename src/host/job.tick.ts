import { CliError } from "../cli.error.ts";
import { runFolder } from "../jobs/job.central.ts";
import { DEFAULT_CONCURRENT_RUNS } from "../jobs/job.limits.ts";
import { getRun, listRuns, runningRuns } from "../jobs/job.ledger.ts";
import { jobNotice } from "../commands/job.format.ts";
import { callNameOf } from "../web/lib/manager.callname.ts";
import { managerName } from "../web/lib/plain.names.ts";
import { changedNothing, passingFailure, RETRY_WAIT_MS } from "../jobs/job.retry.ts";
import { closeDeletedRun, expireJobs, finishRun, listJobs, pauseJob, recordCheck, skipRun, startRun, takeNotices } from "../jobs/job.store.ts";
import type { Job, JobRun } from "../jobs/job.types.ts";
import { checkDrafts, sendPending, startAsk, type AskDeps } from "./job.ask.ts";
import { abortClosedLightRuns, isLightRunning } from "./job.light.ts";
import { endSession, runCheck, startJobRun } from "./job.runner.ts";

// The host's job tick (every minute): expire, close runs that ended or overran, run loop checks, then start due jobs
// within the caps (D9): runs at once, overlap = skip, per-run time, per-job daily spend, global budget pause.

export const JOB_INTERVAL_MS = 60_000;
const MIN_MS = 60_000;
const LIST_LIMIT = 200;

export interface JobTickDeps extends AskDeps {
  /** True while the global budget pauses managers: no job starts then. */
  budgetPaused: () => boolean;
  /** USD one session has spent today, null when unknown. */
  sessionSpendUsd: (managerId: string) => number | null;
  /** Tells the owner a job failed or paused (the notify command). */
  notify: (text: string) => void;
  /** Tells the owner a manager made or changed a job that starts at once (dashboard notice and Telegram); called before the job's first run. */
  announce: (title: string, body: string, dash: Pick<ReturnType<typeof jobNotice>, "code" | "message" | "facts" | "href">) => void;
  /** Queues a telegram job's text to the owner's paired Telegram (masked, sent once per `dedupe`); "off" when not paired. */
  ownerText: (text: string, dedupe: string) => "queued" | "duplicate" | "refused" | "off";
  now?: () => Date;
  maxConcurrent?: number;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
let busy = false;
let pass: Promise<void> | null = null;
let hostDeps: JobTickDeps | null = null;

/** The host's tick deps, set when its timers start, so Run now (`jobs.kick`) runs the same tick at once. */
export function registerJobTick(d: JobTickDeps | null): void {
  hostDeps = d;
}

/**
 * Runs one tick now (Run now / Send now): after a pass that is still running, so nothing runs twice. Every cap and the
 * telegram de-dupe apply as on the minute tick. False when this process has no job tick (not the host).
 */
export async function kickJobTick(): Promise<boolean> {
  const d = hostDeps;
  if (!d) return false;
  while (pass) await pass;
  await jobTick(d);
  return true;
}

/** One pass. Never throws; a pass that is still running makes the next one a no-op. */
export async function jobTick(d: JobTickDeps): Promise<void> {
  if (busy) return;
  busy = true;
  let done!: () => void;
  pass = new Promise((r) => (done = r));
  try {
    const now = (d.now ?? (() => new Date()))();
    for (const j of await expireJobs(now)) d.notify(`Job ${j.id} expired`);
    for (const { job, notice } of await takeNotices()) {
      const maker = d.registry.list().find((m) => `manager:${m.id}` === job.createdBy);
      const { title, body, ...dash } = jobNotice(job, notice, maker ? callNameOf(maker) : managerName(job.createdBy));
      d.announce(title, body, dash);
    }
    await sweepRuns(d, now);
    await checkDrafts(d, now);
    // Answers of session runs, reported since the last pass; a finished once job is "done" by now.
    await sendPending(d, (await listJobs({ limit: LIST_LIMIT })).items.filter((j) => j.status === "active" || j.status === "paused" || j.status === "done"), now);
    if (d.budgetPaused()) return;
    await startDue(d, now);
  } catch (err) {
    d.log(`job tick failed: ${msg(err)}`);
  } finally {
    busy = false;
    pass = null;
    done();
  }
}

/** Closes running runs whose session is gone or past the time cap, and ends sessions of runs that are over. */
async function sweepRuns(d: JobTickDeps, now: Date): Promise<void> {
  abortClosedLightRuns();
  const running = runningRuns();
  const live = new Set(running.map((r) => r.managerId));
  for (const r of running) {
    try {
      const job = (await listJobs({ limit: LIST_LIMIT })).items.find((j) => j.id === r.jobId);
      if (!job && (await closeDeletedRun(r.id, now))) continue;
      if (job?.type === "ask" && r.managerId === "") {
        await closeLostLightRun(d, job, r, now);
        continue;
      }
      // A trial's failure tells nobody: its card shows it.
      const tell = job?.draft ? () => {} : d.notify;
      const rec = d.registry.list().find((m) => m.id === r.managerId);
      const over = job && now.getTime() - Date.parse(r.startedAt) >= job.caps.maxRuntimeMin * MIN_MS;
      const gone = !rec || rec.pid === null;
      // A turn that failed on the API's side and that nobody sends again leaves its session idle until the time cap.
      const stuck = !gone && rec.lastTurnOk === false && rec.lastError?.next === "owner" && !["starting", "working", "waiting"].includes(rec.status)
        && now.getTime() - Date.parse(rec.lastError.at) >= RETRY_WAIT_MS;
      if (!over && !gone && !stuck) continue;
      const retry = !over && !r.retryOf && !!rec && passingFailure(rec) && changedNothing(rec.sessionId ?? rec.id, d.log);
      if (!over && !gone && !retry) continue; // an idle session with work in it stays, as before, until the time cap
      // A live session is ended before the run closes, so nothing can change after the transcript was read.
      if (!gone && retry && (!(await endSession(d, r.managerId, true)) || !changedNothing(rec.sessionId ?? rec.id, d.log))) continue;
      const cost = d.sessionSpendUsd(r.managerId);
      const res = await finishRun(r.id, {
        status: over ? "timeout" : "failed",
        summary: over ? `timed out after ${job!.caps.maxRuntimeMin} min without a report` : "the session ended without a report",
        ...(cost === null ? {} : { costUsd: cost }),
        retry,
      }, "system", now);
      if (res.job.retryOf === r.id) d.log(`job ${r.jobId}: run ${r.n} failed and changed nothing, it is tried once more`);
      else tell(`Job ${r.jobId} run ${r.n} ${over ? "timed out" : "failed"}${r.retryOf ? " (tried twice)" : ""}`);
      if (res.job.status === "paused") tell(`Job ${r.jobId} paused (${res.job.pauseReason})`);
      await endSession(d, r.managerId, true);
    } catch (err) {
      d.log(`job run ${r.id}: could not close it: ${msg(err)}`);
    }
  }
  // Unattended sessions whose run is over (reported, or from a previous host) end once quiet.
  for (const m of d.registry.list()) if (m.unattended && !live.has(m.id)) await endSession(d, m.id, false);
}

/** A light run nobody is carrying out any more (the app restarted): closed as failed and tried once more. */
async function closeLostLightRun(d: JobTickDeps, job: Job, r: JobRun, now: Date): Promise<void> {
  // It may have ended since the running runs were read.
  if (isLightRunning(r.id) || getRun(r.id)?.status !== "running") return;
  const res = await finishRun(r.id, { status: "failed", summary: "the app was restarted", retry: !r.retryOf }, "system", now);
  if (res.job.retryOf === r.id || job.draft) return;
  d.notify(`Job ${job.id} run ${r.n} failed: the app was restarted`);
  if (res.job.status === "paused") d.notify(`Job ${job.id} paused (${res.job.pauseReason})`);
}

/** Today's spend of a job: its runs from midnight, each by its own session's spend. */
function spentToday(d: JobTickDeps, job: Job, now: Date): number {
  const day = now.toISOString().slice(0, 10);
  return listRuns(job.id, 50).filter((r) => r.startedAt.slice(0, 10) === day).reduce((s, r) => s + (r.costUsd ?? d.sessionSpendUsd(r.managerId) ?? 0), 0);
}

async function startDue(d: JobTickDeps, now: Date): Promise<void> {
  const max = d.maxConcurrent ?? DEFAULT_CONCURRENT_RUNS;
  let count = runningRuns().length;
  // A draft's trial is paused but asked for with Run now.
  const jobs = (await listJobs({ limit: LIST_LIMIT })).items.filter((j) => j.status === "active" || (j.status === "paused" && j.draft?.saved === false && j.runNowAt));
  for (const job of jobs) {
    try {
      let lastCheck: number | undefined;
      const last = job.lastRunId ? getRun(job.lastRunId) : undefined;
      if (job.type === "loop" && job.loop?.checkCmd && last?.status === "ok" && !last.check) {
        const check = await (d.check ?? runCheck)(job.loop.checkCmd, runFolder(job.project));
        const after = await recordCheck(last.id, check, now);
        if (after.status !== "active") continue;
        lastCheck = check.exit;
      } else lastCheck = last?.check?.exit;
      const due = job.status === "paused" ? job.runNowAt : job.nextDueAt;
      if (!due || Date.parse(due) > now.getTime()) continue;
      if (job.type === "telegram") {
        await sendTelegramJob(d, job, now);
        continue;
      }
      if (last?.status === "running") {
        await skipRun(job.id, now);
        continue;
      }
      if (job.type === "ask") {
        if (await startAsk(d, job, spentToday(d, job, now), count < max, now)) count++;
        continue;
      }
      if (spentToday(d, job, now) >= job.caps.usdPerDay) {
        await pauseJob(job.id, "system", "budget", now);
        d.notify(`Job ${job.id} paused (budget)`);
        continue;
      }
      if (count >= max) continue;
      count++;
      await startJobRun(d, job, lastCheck, now);
    } catch (err) {
      await onStartFailure(d, job, err, now);
    }
  }
}

/** A telegram job's run: its text goes to the owner's Telegram, the run is opened and closed at once. No session, no model. */
async function sendTelegramJob(d: JobTickDeps, job: Job, now: Date): Promise<void> {
  const run = await startRun(job.id, "", now);
  let sent: ReturnType<JobTickDeps["ownerText"]> | Error;
  try {
    sent = d.ownerText(job.brief, `job:${job.id}:${run.id}`);
  } catch (err) {
    sent = err instanceof Error ? err : new Error(String(err));
  }
  const ok = sent === "queued" || sent === "duplicate";
  const summary = ok ? "sent to Telegram" : sent === "off" ? "Telegram not paired" : sent === "refused" ? "the owner's Telegram settings did not take the message" : `could not send: ${msg(sent)}`;
  const res = await finishRun(run.id, { status: ok ? "ok" : "failed", summary }, "system", now);
  if (ok) return;
  d.notify(`Job ${job.id} run ${run.n} failed: ${summary}`);
  if (res.job.status === "paused") d.notify(`Job ${job.id} paused (${res.job.pauseReason})`);
}

/** A session that can't start pauses the job (manager-missing) unless the host is only at its manager cap, which is retried. */
async function onStartFailure(d: JobTickDeps, job: Job, err: unknown, now: Date): Promise<void> {
  d.log(`job ${job.id}: could not run: ${msg(err)}`);
  if (err instanceof CliError && err.reason === "conflict") return;
  try {
    await pauseJob(job.id, "system", "manager-missing", now);
    d.notify(`Job ${job.id} paused (no manager could start)`);
  } catch (e) {
    d.log(`job ${job.id}: could not pause it after a failed start: ${msg(e)}`);
  }
}
