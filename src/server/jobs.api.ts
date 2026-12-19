import { CliError, REASON_STATUS } from "../cli.error.ts";
import { getRun, listRuns } from "../jobs/job.ledger.ts";
import { createJob, DEFAULT_LIMIT, editJob, extendJob, getJob, getJobOrRemoved, listJobs, MAX_LIMIT, pauseJob, removeJob, resumeJob } from "../jobs/job.store.ts";
import { runNowAndKick } from "../jobs/job.kick.ts";
import { isWaitingForOk, JOB_STATUSES, type Job, type JobRun, type JobStatus } from "../jobs/job.types.ts";
import type { JobInput, JobPatch } from "../jobs/job.validate.ts";
import type { ApiModule } from "./api.routes.ts";
import type { JobListResponse, JobRunsResponse, JobView, JobWriteResponse } from "./jobs.types.ts";
import { isObject } from "./managers.service.ts";
import { isPrivacy, privatePath } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// /api/jobs: GET list (?status=&project=&limit=&before=), GET /:id, GET /:id/runs (?limit=&before=), POST add,
// PATCH /:id (edit, create's rules), POST /:id/{pause,resume,extend,run}, DELETE /:id (soft). Every dashboard write is the
// owner's. "run" only makes the job due now: the host's tick starts it, with every cap, so there is no second runner.

const BASE = "/api/jobs";
const ITEM = /^\/api\/jobs\/(j\d{1,9})$/;
const RUNS = /^\/api\/jobs\/(j\d{1,9})\/runs$/;
const ACT = /^\/api\/jobs\/(j\d{1,9})\/(pause|resume|extend|run)$/;
const OWNER = "owner";
const RUNS_MAX = 200;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const bad = (error: string, status = REASON_STATUS.invalid) => Response.json({ error }, { status });
const uint = (v: string | null) => (v === null || v === "" ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);
const num = (id: string) => Number(id.slice(1));
const failed = (err: unknown) => err instanceof CliError ? bad(err.message, / not found$/.test(err.message) ? REASON_STATUS.not_found : REASON_STATUS[err.reason]) : undefined;

function isWritePath(method: string, p: string): boolean {
  const path = clean(p);
  if (method === "POST") return path === BASE || ACT.test(path);
  return (method === "DELETE" || method === "PATCH") && ITEM.test(path);
}

/** Cost recorded by the job's runs that started today (UTC). Reads the ledger tail, which holds a job's recent runs. */
function spentToday(id: string, now = new Date()): number {
  const day = now.toISOString().slice(0, 10);
  return listRuns(id, RUNS_MAX).filter((r) => r.startedAt.slice(0, 10) === day).reduce((s, r) => s + (r.costUsd ?? 0), 0);
}

function view(j: Job): JobView {
  const lastRun = j.lastRunId ? getRun(j.lastRunId) : undefined;
  return { ...j, project: isPrivacy() ? privatePath(j.project) : j.project, spentToday: spentToday(j.id), waitingForOk: isWaitingForOk(j), ...(lastRun ? { lastRun } : {}) };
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

function runs(id: string, q: URLSearchParams): Response {
  const p = page(q);
  if (p instanceof Response) return p;
  const rows = listRuns(id, RUNS_MAX).filter((r: JobRun) => p.before === undefined || num(r.id) < p.before);
  const items = rows.slice(0, p.limit);
  return Response.json({ items, left: rows.length - items.length, ...(rows.length > p.limit ? { next: num(items.at(-1)!.id) } : {}) } satisfies JobRunsResponse);
}

/** Only the fields a job is made of; anything else in the body is ignored. */
function inputOf(b: Record<string, unknown>): JobInput {
  const { type, agent, project, division, brief, schedule, loop, caps, expiresAt } = b;
  return { type, agent, project, division, brief, schedule, loop, caps, expiresAt } as JobInput;
}

/** The edit fields the body has; a project sent back masked (privacy mode) is the job's own and stays. */
async function patchOf(id: string, b: Record<string, unknown>): Promise<JobPatch> {
  const all = inputOf(b) as unknown as Record<string, unknown>;
  const patch = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as JobPatch;
  if (isPrivacy() && patch.project !== undefined && patch.project === privatePath((await getJob(id)).project)) delete patch.project;
  return patch;
}

async function apply(method: string, path: string, b: Record<string, unknown>): Promise<JobWriteResponse> {
  const act = ACT.exec(path);
  if (act) {
    const id = act[1]!;
    if (act[2] === "pause") return { job: view(await pauseJob(id, OWNER)) };
    if (act[2] === "resume") return { job: view(await resumeJob(id, OWNER)) };
    if (act[2] === "run") {
      const r = await runNowAndKick(id, OWNER);
      return { job: view(r.job), ran: r.ran, ...(r.note ? { note: r.note } : {}) };
    }
    return { job: view(await extendJob(id, b.days as number, OWNER)) };
  }
  const id = ITEM.exec(path)?.[1];
  if (id && method === "DELETE") return { job: view(await removeJob(id, OWNER)) };
  if (id && method === "PATCH") return { job: view(await editJob(id, await patchOf(id, b), OWNER)) };
  return { job: view(await createJob(inputOf(b), OWNER)) };
}

export const jobsModule: ApiModule = {
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: isWritePath,
  async read(_db, url) {
    const path = clean(url.pathname);
    if (path === BASE) return list(url.searchParams);
    const one = ITEM.exec(path)?.[1], many = RUNS.exec(path)?.[1];
    try {
      if (one) return Response.json({ job: view(await getJob(one)) });
      if (many) {
        await getJobOrRemoved(many); // a removed job's history stays readable
        return runs(many, url.searchParams);
      }
    } catch (err) {
      const res = failed(err);
      if (res) return res;
      throw err;
    }
    return bad("no such route", REASON_STATUS.not_found);
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(req.method, pathname) });
    if (!checked.ok) return checked.res;
    if (req.method !== "DELETE" && !isObject(checked.body)) return bad("body must be a JSON object");
    try {
      return Response.json(await apply(req.method, clean(pathname), (checked.body ?? {}) as Record<string, unknown>));
    } catch (err) {
      // The store reports a missing job as a plain "not found" CliError.
      return failed(err) ?? bad(`Could not change the job: ${(err as Error).message}`, REASON_STATUS.server);
    }
  },
};
