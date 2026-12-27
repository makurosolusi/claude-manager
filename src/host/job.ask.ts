import { CliError } from "../cli.error.ts";
import { readAnswer } from "../jobs/job.answer.ts";
import { getRun } from "../jobs/job.ledger.ts";
import { ASK_CATCH_UP_MS } from "../jobs/job.limits.ts";
import { draftReady, finishRun, listJobs, markSent, skipRun, startRun } from "../jobs/job.store.ts";
import { jobSubject, type AskMissing, type Job, type RunSent } from "../jobs/job.types.ts";
import { startLightRun, type LightDeps } from "./job.light.ts";
import { startJobRun, type JobRunnerDeps } from "./job.runner.ts";

// What the job tick does for ask jobs only: start a run (light or session), send an answer, turn a saved draft on.

export interface AskDeps extends JobRunnerDeps, LightDeps {
  /** Queues a text to the owner's paired Telegram (masked, sent once per `dedupe`); "off" when not paired. */
  ownerText: (text: string, dedupe: string) => "queued" | "duplicate" | "refused" | "off";
  /** What a saved draft still waits for; without it drafts stay as they are. */
  missingFor?: (job: Job) => Promise<AskMissing[]>;
}

const MIN_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const titleOf = (job: Job) => job.title ?? jobSubject(job);
const isLight = (job: Job) => !job.needs?.some((n) => n === "project" || n === "app");
const sending = new Set<string>();
/** The clock minute each `missingFor` was last asked in. */
const askedIn = new WeakMap<NonNullable<AskDeps["missingFor"]>, number>();

/** Sends a finished run's kept answer to Telegram, once; when it can't go the run stays ok and the owner is told once. */
export async function sendAnswer(d: AskDeps, job: Job, runId: string): Promise<void> {
  const run = getRun(runId);
  if (run?.deliver !== "telegram" || run.status !== "ok" || !run.answer || run.sent || sending.has(runId)) return;
  sending.add(runId);
  try {
    const answer = readAnswer(job.id, runId);
    if (answer === undefined) return;
    let sent: RunSent;
    let why = "";
    try {
      const result = d.ownerText(`${titleOf(job)}\n\n${answer}`, `job:${job.id}:${runId}`);
      sent = result === "duplicate" ? "queued" : result;
    } catch (err) {
      sent = "refused";
      why = msg(err);
      d.log(`job ${job.id}: run ${runId} could not be sent: ${why}`);
    }
    await markSent(runId, sent);
    if (sent === "queued" || job.draft) return;
    const reason = sent === "off" ? "Telegram is not linked" : why || "the Telegram settings did not take the message";
    d.notify(`"${titleOf(job)}" was not sent to Telegram: ${reason}. The answer is kept in the job's history.`);
  } finally {
    sending.delete(runId);
  }
}

/** Sends what a session run reported, or a light run finished just before the host stopped. Never throws. */
export async function sendPending(d: AskDeps, jobs: readonly Job[], now: Date): Promise<void> {
  for (const job of jobs) {
    if (job.type !== "ask" || !job.lastRunId) continue;
    try {
      const ended = getRun(job.lastRunId)?.endedAt;
      if (ended && now.getTime() - Date.parse(ended) <= ASK_CATCH_UP_MS) await sendAnswer(d, job, job.lastRunId);
    } catch (err) {
      d.log(`job ${job.id}: the answer of run ${job.lastRunId} was not sent: ${msg(err)}`);
    }
  }
}

/** Turns on each saved draft that misses nothing any more, asked at most once a clock minute. Never throws. */
export async function checkDrafts(d: AskDeps, now: Date): Promise<void> {
  const missingFor = d.missingFor;
  const minute = Math.floor(now.getTime() / MIN_MS);
  if (!missingFor || askedIn.get(missingFor) === minute) return;
  askedIn.set(missingFor, minute);
  for (const job of (await listJobs({ status: "paused", limit: 200 })).items) {
    if (!job.draft?.saved) continue;
    try {
      if ((await missingFor(job)).length) continue;
      // Edited while it was looked at: it stays a draft and is checked again next minute.
      if ((await draftReady(job.id, now, job.updatedAt)).status === "active") d.notify(`"${titleOf(job)}" is on now.`);
    } catch (err) {
      d.log(`job ${job.id}: its draft could not be checked: ${msg(err)}`);
    }
  }
}

/** Closes a trial that could not start, so its card says why. */
async function failTrial(job: Job, why: string, now: Date): Promise<void> {
  const run = await startRun(job.id, "", now);
  await finishRun(run.id, { status: "failed", summary: why }, "system", now);
}

/**
 * Starts a due ask job; true when a run now takes a slot. `spentUsd` is today's spend: once the day's cap is used up the
 * run is skipped (a one-time job waits for the next day) and the job stays on.
 */
export async function startAsk(d: AskDeps, job: Job, spentUsd: number, free: boolean, now: Date): Promise<boolean> {
  const left = job.caps.usdPerDay - spentUsd;
  if (left <= 0) {
    if (job.draft) await failTrial(job, "today's budget for this job is used up", now);
    else if (!job.schedule?.on) await skipRun(job.id, now);
    return false;
  }
  if (!free) return false;
  if (isLight(job)) {
    try {
      await startLightRun(d, job, Number(left.toFixed(4)), now, (run) => sendAnswer(d, job, run.id));
    } catch (err) {
      d.log(`job ${job.id}: its light run could not start: ${msg(err)}`);
      return false;
    }
    return true;
  }
  try {
    await startJobRun(d, job, undefined, now);
  } catch (err) {
    // A trial is not active, so the usual pause can't take it: without this it would be tried every minute.
    if (!job.draft || (err instanceof CliError && err.reason === "conflict")) throw err;
    d.log(`job ${job.id}: its trial could not start: ${msg(err)}`);
    await failTrial(job, `no session could start: ${msg(err)}`, now);
    return false;
  }
  return true;
}
