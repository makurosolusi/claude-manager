import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { projectRootOf } from "../host/pins.ts";
import { BRIEF_MAX, CAP_CEILINGS, CHECK_CMD_MAX, DAY_MS, DEFAULT_CAPS, DEFAULT_EXPIRY_DAYS, MAX_EXPIRY_DAYS, MIN_EVERY_MIN, MIN_GAP_MIN } from "./job.limits.ts";
import { AT_RE, localTimeZone, nextDue, validTimeZone } from "./job.next.ts";
import { JOB_TYPES, type Job, type JobActor, type JobCaps, type JobLoop, type JobSchedule, type JobType } from "./job.types.ts";

export interface JobInput {
  type: JobType;
  agent: string;
  project: string;
  division?: string;
  brief: string;
  schedule?: { every?: number; at?: string; days?: number[]; tz?: string };
  loop?: { checkCmd?: string; gapMin?: number };
  caps?: Partial<JobCaps>;
  /** ISO time; default now + 7 days. */
  expiresAt?: string;
}

const ACTOR_RE = /^(owner|system|manager:[A-Za-z0-9._-]{1,64})$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const fail = (m: string): never => { throw new CliError(m); };

export const checkActor = (a: string) => { if (!ACTOR_RE.test(a)) fail(`invalid actor ${JSON.stringify(String(a).slice(0, 60))}: expected "owner", "system" or "manager:<id>"`); };

/** Masked, trimmed, capped text; empty is an error naming `field`. */
export function cleanText(field: string, v: unknown, max: number): string {
  if (typeof v !== "string" || !v.trim()) return fail(`${field} is required`);
  if (v.trim().length > max) fail(`${field} is ${v.trim().length} characters; the limit is ${max}`);
  return maskText(v.trim(), { prose: true }).text.slice(0, max);
}

function int(field: string, v: unknown, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) return fail(`${field} must be a whole number of at least ${min}; got ${JSON.stringify(v)}`);
  if (v > max) fail(`${field} is ${v}; the maximum is ${max}`);
  return v;
}

function checkCaps(c: Partial<JobCaps> = {}): JobCaps {
  const usd = c.usdPerDay ?? DEFAULT_CAPS.usdPerDay;
  if (typeof usd !== "number" || !(usd > 0)) fail(`caps.usdPerDay must be above 0; got ${JSON.stringify(usd)}`);
  if (usd > CAP_CEILINGS.usdPerDay) fail(`caps.usdPerDay is ${usd}; the maximum is ${CAP_CEILINGS.usdPerDay}`);
  return {
    maxRuns: int("caps.maxRuns", c.maxRuns ?? DEFAULT_CAPS.maxRuns, 1, CAP_CEILINGS.maxRuns),
    maxRuntimeMin: int("caps.maxRuntimeMin", c.maxRuntimeMin ?? DEFAULT_CAPS.maxRuntimeMin, 1, CAP_CEILINGS.maxRuntimeMin),
    usdPerDay: usd,
    failPause: int("caps.failPause", c.failPause ?? DEFAULT_CAPS.failPause, 1, CAP_CEILINGS.failPause),
  };
}

function checkSchedule(s: JobInput["schedule"]): JobSchedule {
  if (!s) return fail("a schedule job needs a schedule");
  if ((s.every === undefined) === (s.at === undefined)) fail('schedule needs exactly one of "every" (minutes) or "at" (HH:MM)');
  const tz = s.tz ?? localTimeZone();
  if (!validTimeZone(tz)) fail(`schedule.tz ${JSON.stringify(tz)} is not a time zone name such as Asia/Jakarta`);
  if (s.every !== undefined) {
    if (typeof s.every !== "number" || !Number.isInteger(s.every) || s.every < MIN_EVERY_MIN) fail(`schedule.every must be a whole number of at least ${MIN_EVERY_MIN} minutes; got ${JSON.stringify(s.every)}`);
    return { every: s.every, tz };
  }
  if (!AT_RE.test(String(s.at))) fail(`schedule.at must look like 08:00; got ${JSON.stringify(s.at)}`);
  const days = s.days ?? [];
  if (!Array.isArray(days) || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) fail("schedule.days must list weekdays as numbers 0 (Sunday) to 6");
  return { at: s.at, ...(days.length ? { days: [...new Set(days)].sort() } : {}), tz };
}

function checkLoop(l: JobInput["loop"], by: JobActor): JobLoop {
  const gapMin = int("loop.gapMin", l?.gapMin ?? MIN_GAP_MIN, MIN_GAP_MIN, Number.MAX_SAFE_INTEGER);
  if (l?.checkCmd === undefined) return { gapMin };
  // The check runs a shell command in the project: only the owner writes one, so an agent can't plant a command.
  if (by !== "owner") fail("loop.checkCmd is owner-only: a manager cannot set a command the host will run");
  return { checkCmd: cleanText("loop.checkCmd", l.checkCmd, CHECK_CMD_MAX), gapMin };
}

/** Validates `input` and builds the job (id given): an owner's starts active, anyone else's starts paused until the owner resumes it. */
export function buildJob(input: JobInput, by: JobActor, id: string, now: Date): Job {
  checkActor(by);
  if (!JOB_TYPES.includes(input.type)) fail(`type must be one of: ${JOB_TYPES.join(", ")}`);
  if (typeof input.agent !== "string" || !NAME_RE.test(input.agent)) fail(`agent must be an agent name; got ${JSON.stringify(String(input.agent).slice(0, 60))}`);
  if (input.division !== undefined && !NAME_RE.test(input.division)) fail(`division must be a division id; got ${JSON.stringify(String(input.division).slice(0, 60))}`);
  if (typeof input.project !== "string" || !input.project.trim()) fail("project is required");
  const brief = cleanText("brief", input.brief, BRIEF_MAX);
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + DEFAULT_EXPIRY_DAYS * DAY_MS).toISOString();
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp) || exp <= now.getTime()) fail(`expiresAt must be a future ISO time; got ${JSON.stringify(String(expiresAt).slice(0, 40))}`);
  if (exp > now.getTime() + MAX_EXPIRY_DAYS * DAY_MS) fail(`expiresAt is more than ${MAX_EXPIRY_DAYS} days away; the maximum is ${MAX_EXPIRY_DAYS} days`);
  const schedule = input.type === "schedule" ? checkSchedule(input.schedule) : undefined;
  const loop = input.type === "loop" ? checkLoop(input.loop, by) : undefined;
  const owner = by === "owner" || by === "system";
  const at = now.toISOString();
  return {
    id, type: input.type, agent: input.agent, project: projectRootOf(input.project.trim()), ...(input.division ? { division: input.division } : {}), brief,
    ...(schedule ? { schedule } : {}), ...(loop ? { loop } : {}), caps: checkCaps(input.caps), expiresAt: new Date(exp).toISOString(),
    status: owner ? "active" : "paused", ...(owner ? {} : { pauseReason: "owner" as const }), runs: 0, failStreak: 0,
    ...(owner ? { nextDueAt: (schedule ? nextDue(schedule, now) : now).toISOString() } : {}),
    createdBy: by, createdAt: at, updatedAt: at,
  };
}

/** What an edit may change: any create field; absent ones keep the job's value (caps merge per field). */
export type JobPatch = Partial<JobInput>;

/**
 * The job after `patch`, validated exactly like a create (same caps, ceilings and owner-only check command). Counters,
 * history and the author stay. A manager edits only a job it wrote, and the edit waits for the owner's OK again, like a
 * job it creates. An owner's edit keeps the status; an active schedule's next run is worked out again from `now`.
 */
export function applyEdit(j: Job, patch: JobPatch, by: JobActor, now: Date): Job {
  checkActor(by);
  if (by !== "owner" && j.createdBy !== by) fail(`${by} cannot edit job ${j.id}: it was written by ${j.createdBy}`);
  if (j.status === "done") fail(`job ${j.id} is done; add a new job instead`);
  const type = patch.type ?? j.type;
  const input: JobInput = {
    type, agent: patch.agent ?? j.agent, project: patch.project ?? j.project, division: patch.division ?? j.division, brief: patch.brief ?? j.brief,
    ...(type === "schedule" ? { schedule: patch.schedule ?? j.schedule } : { loop: patch.loop ?? j.loop }),
    caps: { ...j.caps, ...patch.caps }, expiresAt: patch.expiresAt ?? j.expiresAt,
  };
  const next = buildJob(input, by, j.id, now);
  if (next.caps.maxRuns <= j.runs) fail(`caps.maxRuns is ${next.caps.maxRuns} but job ${j.id} has already run ${j.runs} times; set at least ${j.runs + 1}`);
  const owner = by === "owner";
  const status = owner ? j.status : "paused";
  const out: Job = {
    ...next, status, runs: j.runs, failStreak: j.failStreak, createdBy: j.createdBy, createdAt: j.createdAt, updatedAt: now.toISOString(),
    ...(j.lastRunId ? { lastRunId: j.lastRunId } : {}), ...(j.lastResult ? { lastResult: j.lastResult } : {}),
    ...(owner && j.approvedAt ? { approvedAt: j.approvedAt } : {}),
    ...(owner ? (j.pauseReason ? { pauseReason: j.pauseReason } : {}) : { pauseReason: "owner" as const }),
  };
  delete out.nextDueAt;
  // A loop keeps its pending slot (none while a run is open: the report sets it); a job that just became a loop starts now.
  const due = status !== "active" ? undefined : out.schedule ? nextDue(out.schedule, now).toISOString() : j.type === "loop" ? j.nextDueAt : now.toISOString();
  if (due) out.nextDueAt = due;
  return out;
}
