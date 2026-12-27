import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { appendEvent, type EventKind } from "../events/events.log.ts";
import { projectRootOf } from "../host/pins.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { readJson, writeJson } from "../storage/json.file.ts";
import { sameFolder } from "../storage/path.same.ts";
import { keepAnswer } from "./job.answer.ts";
import { ASK_CATCH_UP_MS, DAY_MS, MAX_EXPIRY_DAYS, MAX_JOBS_PER_MANAGER, RESULT_MAX } from "./job.limits.ts";
import { appendRun, getRun, jobsDir } from "./job.ledger.ts";
import { nextDue, nextLoopDue } from "./job.next.ts";
import { RETRY_WAIT_MS } from "./job.retry.ts";
import {
  isEndless, JOB_STATUSES, type AskMissing, type Job, type JobActor, type JobNotice, type JobPage, type JobRun, type JobStatus, type PauseReason, type RunSent,
} from "./job.types.ts";
import { applyEdit, buildJob, checkActor, checkMissing, type JobInput, type JobPatch } from "./job.validate.ts";

// Jobs: a JSON file plus the run ledger, every change under one file lock; a delete is soft. The host tick and MCP `job_report` both go through here.

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
interface Doc { nextId: number; nextRunId: number; items: Job[] }

export const jobsFile = () => join(jobsDir(), "jobs.json");
const lockFile = () => join(jobsDir(), "jobs.lock");
const fail = (m: string): never => { throw new CliError(m); };

async function load(): Promise<Doc> {
  const d = await readJson<Doc>(jobsFile());
  return d && Array.isArray(d.items) ? { ...d, nextRunId: d.nextRunId ?? 1 } : { nextId: 1, nextRunId: 1, items: [] };
}

/** Runs `fn` on the loaded doc under the lock; the doc is saved afterwards unless `fn` returns `save: false`. */
async function mutate<T>(fn: (d: Doc) => Promise<{ save?: boolean; result: T }> | { save?: boolean; result: T }): Promise<T> {
  mkdirSync(jobsDir(), { recursive: true, mode: 0o700 });
  chmodSync(jobsDir(), 0o700);
  return withFileLock(lockFile(), async () => {
    const d = await load();
    const { save = true, result } = await fn(d);
    if (save) await writeJson(jobsFile(), d);
    return result;
  });
}

function find(d: Doc, id: string): Job {
  const j = d.items.find((x) => x.id === id);
  return !j || j.status === "deleted" ? fail(`job ${id} not found`) : j;
}

const note = (kind: EventKind, j: Job, now: Date, extra = "") => appendEvent(kind, j.project, `${j.id} (${j.agent})${extra}`, now);
/** When a job next fires if it starts counting from `now`: a schedule's next slot, a loop's immediately. */
const dueFrom = (j: Job, now: Date) => (j.schedule ? nextDue(j.schedule, now) : now).toISOString();
/** A schedule's slot after a run or a skip; a one-time job has none left. */
function moveSlot(j: Job, now: Date): void {
  if (j.schedule && !j.schedule.on) j.nextDueAt = nextDue(j.schedule, now).toISOString();
  else delete j.nextDueAt;
}
/** A draft that was tried but never saved: the only paused job that may run, when asked to. */
const isTrial = (j: Job) => j.status === "paused" && j.draft?.saved === false;
const runsLeft = (j: Job) => isEndless(j) || j.runs < j.caps.maxRuns;

/** A waiting retry that will not happen: its failed run counts and shows after all. */
function dropRetry(j: Job): void {
  if (!j.retryOf) return;
  j.lastRunId = j.retryOf;
  j.failStreak++;
  delete j.retryOf;
}

const sentenceKey = (j: Job) => j.brief.trim().replace(/\s+/g, " ").toLowerCase();

/** The owner said this sentence again: his older unsaved tries of it are removed like `jobs rm`, unless one runs or waits to run. */
function removeOlderTrials(d: Doc, added: Job, now: Date): void {
  if (added.type !== "ask" || added.createdBy !== "owner") return;
  for (const j of d.items) {
    if (j === added || j.type !== "ask" || j.createdBy !== "owner" || !isTrial(j) || sentenceKey(j) !== sentenceKey(added)) continue;
    if (j.runNowAt || (j.lastRunId && getRun(j.lastRunId)?.status === "running")) continue;
    Object.assign(j, { status: "deleted", updatedAt: now.toISOString() });
  }
}

/** Adds a job, active at once whoever made it; a manager's is capped per author (MAX_JOBS_PER_MANAGER) and flagged for the owner's notice. Event `job.created`. */
export async function createJob(input: JobInput, by: JobActor, now: Date = new Date()): Promise<Job> {
  return (await createJobOnce(input, by, now, () => false)).job;
}

/** `createJob`, unless a job that is `same` is there: looked up and added under one lock, so two calls make one job. */
export async function createJobOnce(input: JobInput, by: JobActor, now: Date, same: (j: Job) => boolean): Promise<{ job: Job; again: boolean }> {
  const out = await mutate((d) => {
    const there = d.items.findLast((x) => x.status !== "deleted" && same(x));
    if (there) return { save: false, result: { job: there, again: true } };
    const live = d.items.filter((x) => x.createdBy === by && (x.status === "active" || x.status === "paused")).length;
    if (by.startsWith("manager:") && live >= MAX_JOBS_PER_MANAGER) fail(`${by} already has ${live} jobs; the limit is ${MAX_JOBS_PER_MANAGER}. Remove one first: claude-manager jobs rm <id>`);
    const job = buildJob(input, by, `j${d.nextId++}`, now);
    d.items.push(job);
    removeOlderTrials(d, job, now);
    return { result: { job, again: false } };
  });
  if (!out.again) await note("job.created", out.job, now, ` created by ${by}`);
  return out;
}

/** Jobs a manager made or changed that the owner has not been told about, each returned once (the flag is cleared). */
export const takeNotices = (): Promise<{ job: Job; notice: JobNotice }[]> => mutate((d) => {
  const hit = d.items.filter((j) => j.notice && j.status !== "deleted");
  const result = hit.map((j) => ({ job: { ...j }, notice: j.notice! }));
  for (const j of hit) delete j.notice;
  return { save: hit.length > 0, result };
});

export async function getJob(id: string): Promise<Job> {
  return find(await load(), id);
}

/** One job, also a deleted one: its run history stays readable after `jobs rm`. */
export async function getJobOrRemoved(id: string): Promise<Job> {
  return (await load()).items.find((x) => x.id === id) ?? fail(`job ${id} not found`);
}

export interface JobFilter { status?: JobStatus; project?: string; limit?: number; before?: number }
const idNum = (j: Job) => Number(j.id.slice(1));

/** Newest first. Without `status`, deleted jobs are hidden. `next` is the id number to pass as `before` for the older page. */
export async function listJobs(f: JobFilter = {}): Promise<JobPage> {
  if (f.status && !JOB_STATUSES.includes(f.status)) fail(`status must be one of: ${JOB_STATUSES.join(", ")}`);
  const limit = Math.min(Math.max(1, f.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const project = f.project ? projectRootOf(f.project.trim()) : undefined;
  const all = (await load()).items
    .filter((j) => (f.status ? j.status === f.status : j.status !== "deleted"))
    .filter((j) => !project || sameFolder(j.project, project))
    .filter((j) => f.before === undefined || idNum(j) < f.before)
    .sort((a, b) => idNum(b) - idNum(a));
  const items = all.slice(0, limit);
  return { items, ...(all.length > limit ? { next: idNum(items[items.length - 1]!) } : {}) };
}

/** Changes a job with the create rules (see `applyEdit`); event `job.edited`. */
export async function editJob(id: string, patch: JobPatch, by: JobActor, now: Date = new Date()): Promise<Job> {
  const j = await mutate((d) => {
    const i = d.items.indexOf(find(d, id));
    const last = d.items[i]!.lastRunId ? getRun(d.items[i]!.lastRunId!) : undefined;
    dropRetry(d.items[i]!);
    d.items[i] = applyEdit(d.items[i]!, patch, by, now, last?.status === "running");
    return { result: { ...d.items[i]! } };
  });
  await note("job.edited", j, now, ` edited by ${by}`);
  return j;
}

/**
 * Owner-only: makes an active job due now, so the host's next tick starts it through the usual path (runs at once, daily
 * spend, budget pause and failure count all apply); event `job.run-now`. Refused while its last run is still open or its
 * runs are used up. A host that is down starts it when it comes back (the boot rebase keeps this due time).
 */
export async function runJobNow(id: string, by: JobActor, now: Date = new Date()): Promise<Job> {
  checkActor(by);
  if (by !== "owner") fail(`${by} cannot run job ${id} now: only the owner starts a run by hand`);
  const j = await mutate((d) => {
    const x = find(d, id);
    if (x.draft?.saved) fail(`job ${id} is a draft that waits for ${x.draft.missing.join(", ")}; it turns itself on`);
    if (x.status !== "active" && !isTrial(x)) fail(`job ${id} is ${x.status}; ${x.status === "paused" ? "resume it first" : "only an active job can run"}`);
    const open = x.lastRunId ? getRun(x.lastRunId) : undefined;
    // A conflict (409), not bad input: the same request works once the open run is closed.
    if (open?.status === "running") throw new CliError(`job ${id} is already running (run ${open.n}, started ${open.startedAt}); wait for it to finish`, 1, "conflict");
    if (!runsLeft(x)) fail(`job ${id} has used its ${x.caps.maxRuns} runs; raise max runs first`);
    dropRetry(x);
    Object.assign(x, { nextDueAt: now.toISOString(), runNowAt: now.toISOString(), updatedAt: now.toISOString() });
    return { result: { ...x } };
  });
  await note("job.run-now", j, now);
  return j;
}

/** Owner-only: takes back a trial's Run now that has not started; `cancelled` false when there is none (it started). */
export async function cancelRunNow(id: string, by: JobActor, now: Date = new Date()): Promise<{ job: Job; cancelled: boolean }> {
  checkActor(by);
  if (by !== "owner") fail(`${by} cannot cancel the run of job ${id}: only the owner does`);
  return mutate<{ job: Job; cancelled: boolean }>((d) => {
    const x = find(d, id);
    if (!isTrial(x) || !x.runNowAt) return { save: false, result: { job: { ...x }, cancelled: false } };
    delete x.runNowAt;
    delete x.nextDueAt;
    x.updatedAt = now.toISOString();
    return { result: { job: { ...x }, cancelled: true } };
  });
}

/** Pauses an active job. Anyone may pause (the safe direction); `reason` is "owner" unless the host pauses it. */
export async function pauseJob(id: string, by: JobActor, reason: PauseReason = "owner", now: Date = new Date()): Promise<Job> {
  checkActor(by);
  const j = await mutate((d) => {
    const x = find(d, id);
    if (x.status !== "active") fail(`job ${id} is ${x.status}; only an active job can be paused`);
    Object.assign(x, { status: "paused", pauseReason: reason, updatedAt: now.toISOString() });
    dropRetry(x);
    delete x.runNowAt; // a paused job's Run now is void: resume starts it on its own timing
    return { result: { ...x } };
  });
  await note("job.paused", j, now, ` (${reason})`);
  return j;
}

/** Owner-only: a paused job runs again, from now (no catch-up); the error streak resets. */
export async function resumeJob(id: string, by: JobActor, now: Date = new Date()): Promise<Job> {
  checkActor(by);
  if (by !== "owner") fail(`${by} cannot resume job ${id}: only the owner turns a paused job back on`);
  return mutate((d) => {
    const x = find(d, id);
    if (x.status !== "paused") fail(`job ${id} is ${x.status}; only a paused job can be resumed`);
    if (x.draft) fail(x.draft.saved ? `job ${id} waits for ${x.draft.missing.join(", ")}; it turns itself on` : `job ${id} was only tried; save it first`);
    if (!isEndless(x) && Date.parse(x.expiresAt) <= now.getTime()) fail(`job ${id} has expired; extend it first`);
    Object.assign(x, { status: "active", failStreak: 0, nextDueAt: dueFrom(x, now), updatedAt: now.toISOString(), approvedAt: x.approvedAt ?? now.toISOString() });
    delete x.pauseReason;
    delete x.needsOk;
    delete x.runNowAt; // resume sets its own next run; an old Run now must not survive a later boot rebase
    return { result: { ...x } };
  });
}

/** A draft becomes a real job, counting from `now`; a one-time job whose moment passed meanwhile runs at once. */
function activate(j: Job, now: Date): void {
  Object.assign(j, { status: "active", failStreak: 0, nextDueAt: dueFrom(j, now), updatedAt: now.toISOString(), approvedAt: j.approvedAt ?? now.toISOString() });
  if (j.createdBy.startsWith("manager:")) j.notice = "created";
  delete j.pauseReason;
  delete j.draft;
  delete j.runNowAt;
}

/**
 * Saves a tried draft: with nothing `missing` it is active from now, else it stays a draft that waits. A job already
 * active is returned as it is (saved twice). By the owner or the job's author.
 */
export async function saveDraft(id: string, missing: AskMissing[], by: JobActor, now: Date = new Date()): Promise<Job> {
  checkActor(by);
  const waits = checkMissing(missing);
  const j = await mutate((d) => {
    const x = find(d, id);
    if (by !== "owner" && x.createdBy !== by) fail(`${by} cannot save job ${id}: it was written by ${x.createdBy}`);
    if (!x.draft) {
      if (x.status !== "active") fail(`job ${id} is ${x.status}, not a draft`);
      return { save: false, result: { ...x } };
    }
    if (waits.length) Object.assign(x, { draft: { missing: waits, saved: true }, updatedAt: now.toISOString() });
    else activate(x, now);
    return { result: { ...x } };
  });
  await note("job.edited", j, now, ` saved by ${by}`);
  return j;
}

/**
 * The host found nothing missing any more: a saved draft turns itself on. An active job is returned as it is, and so is
 * a draft changed since `checkedAt` (its `updatedAt` when it was looked at): what was found missing no longer holds.
 */
export async function draftReady(id: string, now: Date = new Date(), checkedAt?: string): Promise<Job> {
  const j = await mutate((d) => {
    const x = find(d, id);
    if (!x.draft && x.status === "active") return { save: false, result: { ...x } };
    if (!x.draft?.saved) fail(`job ${id} is not a saved draft`);
    if (checkedAt !== undefined && x.updatedAt !== checkedAt) return { save: false, result: { ...x } };
    activate(x, now);
    return { result: { ...x } };
  });
  if (!j.draft) await note("job.edited", j, now, " turned on by system");
  return j;
}

/** Owner-only: pushes expiry `days` later (counted from the later of now and the old expiry, at most 90 days out); an expired job comes back paused. */
export async function extendJob(id: string, days: number, by: JobActor, now: Date = new Date()): Promise<Job> {
  checkActor(by);
  if (by !== "owner") fail(`${by} cannot extend job ${id}: only the owner does`);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) fail(`days must be a whole number from 1 to ${MAX_EXPIRY_DAYS}; got ${JSON.stringify(days)}`);
  return mutate((d) => {
    const x = find(d, id);
    if (x.status === "done") fail(`job ${id} is done; add a new job instead`);
    const cap = now.getTime() + MAX_EXPIRY_DAYS * DAY_MS;
    x.expiresAt = new Date(Math.min(Math.max(Date.parse(x.expiresAt), now.getTime()) + days * DAY_MS, cap)).toISOString();
    if (x.status === "expired") Object.assign(x, { status: "paused", pauseReason: "owner" as const });
    x.updatedAt = now.toISOString();
    return { result: { ...x } };
  });
}

/** Closes a deleted job's open run: no failure count, event or notice. */
async function closeAsDeleted(runId: string, now: Date): Promise<boolean> {
  const run = getRun(runId);
  if (run?.status !== "running") return false;
  await appendRun({ ...run, endedAt: now.toISOString(), status: "failed", summary: "The job was deleted." });
  return true;
}

/** Soft delete, closing a running run in the same write. The owner deletes any job; a manager only one it created. */
export async function removeJob(id: string, by: JobActor, now: Date = new Date()): Promise<Job> {
  checkActor(by);
  return mutate(async (d) => {
    const x = find(d, id);
    if (by !== "owner" && by !== "system" && x.createdBy !== by) throw new CliError(`${by} cannot delete job ${id}: it was written by ${x.createdBy}`, 1, "invalid");
    if (x.lastRunId) await closeAsDeleted(x.lastRunId, now);
    Object.assign(x, { status: "deleted", updatedAt: now.toISOString() });
    return { result: { ...x } };
  });
}

/** A run still open although its job is deleted (left by an older version) is closed; true when it was. */
export async function closeDeletedRun(runId: string, now: Date = new Date()): Promise<boolean> {
  return mutate(async (d) => {
    const jobId = getRun(runId)?.jobId;
    const gone = d.items.find((x) => x.id === jobId)?.status === "deleted";
    return { save: false, result: gone && (await closeAsDeleted(runId, now)) };
  });
}

/** Marks every active or paused job past its expiry `expired` (event `job.expired`). Returns them. */
export async function expireJobs(now: Date = new Date()): Promise<Job[]> {
  const hit = await mutate((d) => {
    const jobs = d.items.filter((j) => !isEndless(j) && (j.status === "active" || j.status === "paused") && Date.parse(j.expiresAt) <= now.getTime());
    for (const j of jobs) {
      Object.assign(j, { status: "expired", updatedAt: now.toISOString() });
      dropRetry(j);
      delete j.runNowAt; // an expired job's Run now is void
    }
    return { save: jobs.length > 0, result: jobs.map((j) => ({ ...j })) };
  });
  for (const j of hit) await note("job.expired", j, now);
  return hit;
}

/** The job finished its work (a loop's check passed, or the host ended it): status done, event `job.done`. */
export async function completeJob(id: string, now: Date = new Date()): Promise<Job> {
  const j = await mutate((d) => {
    const x = find(d, id);
    if (x.status !== "active") fail(`job ${id} is ${x.status}; only an active job can be completed`);
    Object.assign(x, { status: "done", updatedAt: now.toISOString() });
    delete x.nextDueAt;
    return { result: { ...x } };
  });
  await note("job.done", j, now);
  return j;
}

/** Opens run n+1 of an active job (the manager was woken). A schedule's next slot moves on; a loop waits for the report. */
export async function startRun(jobId: string, managerId: string, now: Date = new Date()): Promise<JobRun> {
  return mutate(async (d) => {
    const j = find(d, jobId);
    const trial = isTrial(j) && j.runNowAt !== undefined;
    if (j.status !== "active" && !trial) fail(`job ${jobId} is ${j.status}; only an active job runs`);
    if (!runsLeft(j)) fail(`job ${jobId} has used its ${j.caps.maxRuns} runs`);
    const run: JobRun = { id: `r${d.nextRunId++}`, jobId, n: ++j.runs, managerId, startedAt: now.toISOString(), status: "running", ...(j.retryOf ? { retryOf: j.retryOf } : {}), ...(j.type === "ask" && j.deliver ? { deliver: j.deliver } : {}) };
    delete j.retryOf;
    Object.assign(j, { lastRunId: run.id, updatedAt: run.startedAt });
    delete j.runNowAt;
    if (trial) delete j.nextDueAt;
    else moveSlot(j, now);
    await appendRun(run);
    return { result: run };
  });
}

/** Records a skipped run (the job was due while its last run still ran) and moves a schedule's next slot. */
export async function skipRun(jobId: string, now: Date = new Date()): Promise<JobRun> {
  return mutate(async (d) => {
    const j = find(d, jobId);
    const at = now.toISOString();
    const run: JobRun = { id: `r${d.nextRunId++}`, jobId, n: j.runs, managerId: "", startedAt: at, endedAt: at, status: "skipped" };
    if (j.schedule) moveSlot(j, now);
    j.updatedAt = at;
    await appendRun(run);
    return { result: run };
  });
}

export interface RunReport { status: "ok" | "failed" | "timeout"; summary?: string; costUsd?: number; check?: { exit: number; ms: number }; /** The host saw a passing failure that changed nothing: try once more. */ retry?: boolean; /** The full answer, kept beside the ledger. */ answer?: string }

/** Stores on a run what happened to its answer's sending. */
export async function markSent(runId: string, sent: RunSent): Promise<JobRun> {
  return mutate(async () => {
    const run = getRun(runId);
    if (!run) return fail(`run ${runId} not found`);
    const marked: JobRun = { ...run, sent };
    await appendRun(marked);
    return { save: false, result: marked };
  });
}

/**
 * Closes a running run with the manager's report (or the host's timeout). A failed or timed-out run adds to the error
 * streak, which pauses the job at `caps.failPause`; the last allowed run ends the job. Unknown or already closed runs throw.
 */
export async function finishRun(runId: string, r: RunReport, by: JobActor, now: Date = new Date()): Promise<{ run: JobRun; job: Job }> {
  checkActor(by);
  if (r.costUsd !== undefined && !(Number.isFinite(r.costUsd) && r.costUsd >= 0)) fail(`costUsd must be a number from 0; got ${JSON.stringify(r.costUsd)}`);
  const events: Array<[EventKind, string]> = [];
  const out = await mutate(async (d) => {
    const run = getRun(runId);
    if (!run) return fail(`run ${runId} not found`);
    if (run.status !== "running") return fail(`run ${runId} was already closed as ${run.status}; report each run once`);
    // A run is closed by the session the host started it in (or by the host itself): never by another manager.
    if (by.startsWith("manager:") && by !== `manager:${run.managerId}`) return fail(`run ${runId} belongs to another session; only the manager the host started it in can report it`);
    const j = find(d, run.jobId);
    const said = r.summary === undefined ? "" : maskText(r.summary.replace(/\s+/g, " ").trim(), { prose: true }).text;
    const tried = !run.retryOf ? "" : r.status === "ok" ? "Second try" : "Tried twice";
    const summary = [tried, said].filter(Boolean).join(": ").slice(0, RESULT_MAX);
    const answered = r.answer !== undefined && keepAnswer(j.id, runId, r.answer);
    // A run from before runs kept their delivery takes the job's, only while nothing changed the job since it started.
    const deliver = run.deliver ?? (j.type === "ask" && j.updatedAt === run.startedAt ? j.deliver : undefined);
    const closed: JobRun = { ...run, ...(deliver ? { deliver } : {}), endedAt: now.toISOString(), status: r.status, ...(summary ? { summary } : {}), ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }), ...(r.check ? { check: r.check } : {}), ...(answered ? { answer: true as const } : {}) };
    await appendRun(closed);
    if (r.retry && r.status === "failed" && !run.retryOf && j.status === "active" && runsLeft(j)) {
      // No lastRunId, failStreak or event while it waits: nothing reaches "Needs you" or Telegram.
      delete j.lastRunId;
      Object.assign(j, { retryOf: runId, nextDueAt: new Date(now.getTime() + RETRY_WAIT_MS).toISOString(), updatedAt: closed.endedAt });
      return { result: { run: closed, job: { ...j } } };
    }
    if (!j.draft) j.failStreak = r.status === "ok" ? 0 : j.failStreak + 1; // a draft's trial never counts against it
    Object.assign(j, { lastRunId: runId, updatedAt: closed.endedAt, ...(summary ? { lastResult: summary } : {}) });
    events.push([r.status === "ok" ? "job.finished" : "job.failed", ` run ${run.n}${isEndless(j) ? "" : `/${j.caps.maxRuns}`}`]);
    // A one-time job with no slot left has had its run, also when it was paused meanwhile.
    const once = !j.draft && !!j.schedule?.on && !j.nextDueAt && (j.status === "active" || j.status === "paused");
    if (once || j.status === "active") {
      if (once || !runsLeft(j)) {
        Object.assign(j, { status: "done" });
        delete j.pauseReason;
        delete j.nextDueAt;
        events.push(["job.done", ` after ${j.runs} runs`]);
      } else if (j.failStreak >= j.caps.failPause) {
        Object.assign(j, { status: "paused", pauseReason: "errors" as const });
        delete j.nextDueAt;
        events.push(["job.paused", ` (errors: ${j.failStreak} in a row)`]);
      } else {
        j.nextDueAt = (j.schedule ? nextDue(j.schedule, now) : nextLoopDue(now, j.loop!.gapMin)).toISOString();
      }
    }
    return { result: { run: closed, job: { ...j } } };
  });
  for (const [kind, extra] of events) await note(kind, out.job, now, extra);
  return out;
}

/** Stores a loop's check result on its finished run (once); exit 0 ends the job as done. Returns the job. */
export async function recordCheck(runId: string, check: { exit: number; ms: number }, now: Date = new Date()): Promise<Job> {
  const job = await mutate(async (d) => {
    const run = getRun(runId);
    if (!run || run.status !== "ok" || run.check) return fail(`run ${runId} is not a finished run waiting for its check`);
    await appendRun({ ...run, check });
    return { save: false, result: { ...find(d, run.jobId) } };
  });
  return check.exit === 0 && job.status === "active" ? completeJob(job.id, now) : job;
}

/**
 * Host boot: a job that came due while the host was down waits for its next slot instead of firing at once (no
 * catch-up). An ask job missed by at most ASK_CATCH_UP_MS, or a one-time one however late, stays due and runs once.
 */
export async function rebaseDue(now: Date = new Date()): Promise<number> {
  const caughtUp = (j: Job) => j.type === "ask" && (!!j.schedule?.on || now.getTime() - Date.parse(j.nextDueAt!) <= ASK_CATCH_UP_MS);
  return mutate((d) => {
    // A job the owner set to run now keeps that: it is a request, not a missed slot.
    const late = d.items.filter((j) => j.status === "active" && !j.runNowAt && !j.retryOf && j.nextDueAt !== undefined && Date.parse(j.nextDueAt) <= now.getTime() && !caughtUp(j));
    for (const j of late) j.nextDueAt = (j.schedule ? nextDue(j.schedule, now) : nextLoopDue(now, j.loop!.gapMin)).toISOString();
    return { save: late.length > 0, result: late.length };
  });
}
