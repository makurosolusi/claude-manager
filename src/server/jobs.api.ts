import type { Database } from "bun:sqlite";
import { knownFolders } from "../claude/claude.projects.ts";
import { OneshotError, type OneshotRun } from "../claude/claude.oneshot.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { readAnswer } from "../jobs/job.answer.ts";
import { withoutCentral } from "../jobs/job.central.ts";
import { getRun, listRuns } from "../jobs/job.ledger.ts";
import { cancelRunNow, createJob, DEFAULT_LIMIT, editJob, extendJob, getJob, getJobOrRemoved, listJobs, MAX_LIMIT, pauseJob, removeJob, resumeJob, saveDraft } from "../jobs/job.store.ts";
import { runNowAndKick } from "../jobs/job.kick.ts";
import { readSentence, type ReadResult } from "../jobs/job.read.ts";
import { createAsk } from "../jobs/job.say.ts";
import { checksOf, missingOf, READY_PROBE, type ReadyProbe } from "../jobs/job.ready.ts";
import { ASK_DELIVERIES, ASK_NEEDS, isWaitingForOk, JOB_STATUSES, type AskDeliver, type AskNeed, type Job, type JobRun, type JobStatus } from "../jobs/job.types.ts";
import type { JobInput, JobPatch } from "../jobs/job.validate.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { ApiModule } from "./api.routes.ts";
import type { JobCheckResponse, JobListResponse, JobRunRow, JobRunsResponse, JobView, JobWriteResponse } from "./jobs.types.ts";
import { isObject } from "./managers.service.ts";
import { isPrivacy, pathOfId, privatePath } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// /api/jobs: GET list (?status=&project=&limit=&before=), GET /:id, GET /:id/runs (?limit=&before=), POST add,
// PATCH /:id (edit, create's rules), POST /:id/{pause,resume,extend,run,save,cancel}, DELETE /:id (soft), POST /read (one sentence
// as a schedule; nothing saved, but it costs money), POST /check (what a card's choices need; no model, nothing saved).
// Every dashboard write is the owner's. "run" only makes the job due now: the host's tick starts it, with every cap, so
// there is no second runner.

const BASE = "/api/jobs";
const READ = `${BASE}/read`;
const CHECK = `${BASE}/check`;
const ITEM = /^\/api\/jobs\/(j\d{1,9})$/;
const RUNS = /^\/api\/jobs\/(j\d{1,9})\/runs$/;
const ACT = /^\/api\/jobs\/(j\d{1,9})\/(pause|resume|extend|run|save|cancel)$/;
const OWNER = "owner";
const RUNS_MAX = 200;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const bad = (error: string, status = REASON_STATUS.invalid) => Response.json({ error }, { status });
const uint = (v: string | null) => (v === null || v === "" ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);
const num = (id: string) => Number(id.slice(1));
const failed = (err: unknown) => err instanceof CliError ? bad(err.message, / not found$/.test(err.message) ? REASON_STATUS.not_found : REASON_STATUS[err.reason]) : undefined;

function isWritePath(method: string, p: string): boolean {
  const path = clean(p);
  if (method === "POST") return path === BASE || path === READ || path === CHECK || ACT.test(path);
  return (method === "DELETE" || method === "PATCH") && ITEM.test(path);
}

/** Cost recorded by the job's runs that started today (UTC). Reads the ledger tail, which holds a job's recent runs. */
function spentToday(id: string, now = new Date()): number {
  const day = now.toISOString().slice(0, 10);
  return listRuns(id, RUNS_MAX).filter((r) => r.startedAt.slice(0, 10) === day).reduce((s, r) => s + (r.costUsd ?? 0), 0);
}

/** An ask job's project may be "" (Central), which is no path to mask. */
const shownPath = (project: string) => (project ? privatePath(project) : "");

/** In privacy mode an ask job's summary and last result may hold its answer, so they are left out like the text. */
const hidesResult = (j: Job) => j.type === "ask" && isPrivacy();
const noSummary = ({ summary: _summary, ...run }: JobRun): JobRun => run;

function view(job: Job): JobView {
  const { lastResult: _lastResult, ...rest } = job;
  const hide = hidesResult(job);
  const j = withoutCentral(hide ? rest : job);
  const run = job.lastRunId ? getRun(job.lastRunId) : undefined;
  const lastRun = run && hide ? noSummary(run) : run;
  return { ...j, project: shownPath(j.project), spentToday: spentToday(j.id), waitingForOk: isWaitingForOk(j), ...(lastRun ? { lastRun } : {}) };
}

function page(q: URLSearchParams): { limit: number; before?: number } | Response {
  const limit = uint(q.get("limit")) ?? DEFAULT_LIMIT;
  if (Number.isNaN(limit) || limit < 1 || limit > MAX_LIMIT) return bad(`limit must be 1 to ${MAX_LIMIT}`);
  const before = uint(q.get("before"));
  if (Number.isNaN(before)) return bad("before must be the next value of the previous page");
  return { limit, before };
}

async function list(q: URLSearchParams): Promise<Response> {
  const p = page(q);
  if (p instanceof Response) return p;
  const status = q.get("status") ?? undefined;
  if (status && !JOB_STATUSES.includes(status as JobStatus)) return bad(`status must be one of: ${JOB_STATUSES.join(", ")}`);
  const out = await listJobs({ status: status as JobStatus | undefined, project: q.get("project") || undefined, limit: p.limit, before: p.before });
  return Response.json({ items: out.items.map(view), ...(out.next === undefined ? {} : { next: out.next }) } satisfies JobListResponse);
}

function runs(job: Job, q: URLSearchParams): Response {
  const { id } = job;
  const p = page(q);
  if (p instanceof Response) return p;
  const rows = listRuns(id, RUNS_MAX).filter((r: JobRun) => p.before === undefined || num(r.id) < p.before);
  const items = rows.slice(0, p.limit).map((row): JobRunRow => {
    const r = hidesResult(job) ? noSummary(row) : row;
    const text = r.answer && !isPrivacy() ? readAnswer(id, r.id) : undefined;
    return text === undefined ? r : { ...r, text };
  });
  return Response.json({ items, left: rows.length - items.length, ...(rows.length > p.limit ? { next: num(items.at(-1)!.id) } : {}) } satisfies JobRunsResponse);
}

/** Only the fields a job is made of; anything else in the body is ignored. */
function inputOf(b: Record<string, unknown>): JobInput {
  const { type, agent, project, division, brief, schedule, loop, caps, expiresAt, title, deliver, needs } = b;
  return { type, agent, project, division, brief, schedule, loop, caps, expiresAt, title, deliver, needs } as JobInput;
}

/** The edit fields the body has; a project sent back masked (privacy mode) is the job's own and stays. */
async function patchOf(id: string, b: Record<string, unknown>): Promise<JobPatch> {
  const all = inputOf(b) as unknown as Record<string, unknown>;
  const patch = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as JobPatch;
  if (isPrivacy() && patch.project !== undefined && patch.project === shownPath((await getJob(id)).project)) delete patch.project;
  if (typeof patch.project === "string") patch.project = pathOfId(patch.project);
  return patch;
}

/** An ask job; a `trial` is not saved and runs once. */
async function askOf(b: Record<string, unknown>, probe: ReadyProbe): Promise<JobWriteResponse> {
  const input = inputOf(b);
  input.project = typeof input.project === "string" ? pathOfId(input.project) : "";
  const trial = b.trial === true;
  const job = await createAsk(input, OWNER, probe, trial);
  return trial ? runNow(job.id) : { job: view(job) };
}

async function runNow(id: string): Promise<JobWriteResponse> {
  const r = await runNowAndKick(id, OWNER);
  return { job: view(r.job), ran: r.ran, ...(r.note ? { note: r.note } : {}) };
}

async function apply(method: string, path: string, b: Record<string, unknown>, probe: ReadyProbe): Promise<JobWriteResponse> {
  const act = ACT.exec(path);
  if (act) {
    const id = act[1]!;
    if (act[2] === "save") return { job: view(await saveDraft(id, await missingOf(await getJob(id), probe), OWNER)) };
    if (act[2] === "pause") return { job: view(await pauseJob(id, OWNER)) };
    if (act[2] === "resume") return { job: view(await resumeJob(id, OWNER)) };
    if (act[2] === "run") return runNow(id);
    if (act[2] === "cancel") {
      const { job, cancelled } = await cancelRunNow(id, OWNER);
      return { job: view(job), cancelled };
    }
    return { job: view(await extendJob(id, b.days as number, OWNER)) };
  }
  const id = ITEM.exec(path)?.[1];
  if (id && method === "DELETE") return { job: view(await removeJob(id, OWNER)) };
  if (id && method === "PATCH") return { job: view(await editJob(id, await patchOf(id, b), OWNER)) };
  if (b.type === "ask") return askOf(b, probe);
  return { job: view(await createJob(inputOf(b), OWNER)) };
}

export interface JobsDeps {
  probe?: ReadyProbe;
  /** Real folders of the known projects. */
  folders?: (db: Database) => string[];
  /** Replaces the reading's process spawn; tests only. */
  run?: OneshotRun;
}

const READ_FAILED = 502;

async function read(text: unknown, folders: string[], d: JobsDeps, signal: AbortSignal): Promise<Response> {
  try {
    const out = await readSentence(text, { folders, signal, ...(d.probe ? { probe: d.probe } : {}), ...(d.run ? { run: d.run } : {}) });
    const reading = "cannot" in out.reading ? out.reading : { ...out.reading, project: shownPath(out.reading.project) };
    return Response.json({ reading, checks: out.checks } satisfies ReadResult);
  } catch (err) {
    if (!(err instanceof OneshotError)) return failed(err) ?? bad(`Could not read the sentence: ${(err as Error).message}`, REASON_STATUS.server);
    if (!signal.aborted) console.error(`jobs: reading a schedule sentence failed ($${err.costUsd.toFixed(4)}): ${redactSecrets(err.cause)}`);
    return bad("Claude could not read this sentence. Try again.", READ_FAILED);
  }
}

/** A card's checks after a chip changed. */
async function check(b: Record<string, unknown>, probe: ReadyProbe): Promise<Response> {
  const { deliver, needs, project } = b;
  if (!ASK_DELIVERIES.includes(deliver as AskDeliver)) return bad(`deliver must be one of: ${ASK_DELIVERIES.join(", ")}`);
  if (!Array.isArray(needs) || !needs.every((n) => ASK_NEEDS.includes(n as AskNeed))) return bad(`needs must be a list of: ${ASK_NEEDS.join(", ")}`);
  if (typeof project !== "string") return bad("project must be text");
  try {
    const checks = await checksOf({ deliver: deliver as AskDeliver, needs: needs as AskNeed[], project: pathOfId(project) }, probe);
    return Response.json({ checks } satisfies JobCheckResponse);
  } catch (err) {
    return bad(`Could not check the job: ${(err as Error).message}`, REASON_STATUS.server);
  }
}

export function makeJobsModule(d: JobsDeps = {}): ApiModule {
  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: isWritePath,
    async read(_db, url) {
      const path = clean(url.pathname);
      if (path === BASE) return list(url.searchParams);
      const one = ITEM.exec(path)?.[1], many = RUNS.exec(path)?.[1];
      try {
        if (one) return Response.json({ job: view(await getJob(one)) });
        if (many) {
          return runs(await getJobOrRemoved(many), url.searchParams); // a removed job's history stays readable
        }
      } catch (err) {
        const res = failed(err);
        if (res) return res;
        throw err;
      }
      return bad("no such route", REASON_STATUS.not_found);
    },
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(req.method, pathname) });
      if (!checked.ok) return checked.res;
      if (req.method !== "DELETE" && !isObject(checked.body)) return bad("body must be a JSON object");
      const body = (checked.body ?? {}) as Record<string, unknown>;
      if (clean(pathname) === READ) return read(body.text, (d.folders ?? knownFolders)(db), d, req.signal);
      if (clean(pathname) === CHECK) return check(body, d.probe ?? READY_PROBE);
      try {
        return Response.json(await apply(req.method, clean(pathname), body, d.probe ?? READY_PROBE));
      } catch (err) {
        // The store reports a missing job as a plain "not found" CliError.
        return failed(err) ?? bad(`Could not change the job: ${(err as Error).message}`, REASON_STATUS.server);
      }
    },
  };
}

export const jobsModule: ApiModule = makeJobsModule();
