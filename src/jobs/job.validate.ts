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

/** Validates `input` and builds the job (id given): it starts active at once, whoever made it; a manager's is flagged so the host tells the owner. */
export function buildJob(input: JobInput, by: JobActor, id: string, now: Date): Job {
  checkActor(by);
  if (!JOB_TYPES.includes(input.type)) fail(`type must be one of: ${JOB_TYPES.join(", ")}`);
  // A telegram job only sends its text: no agent or division runs it.
  const telegram = input.type === "telegram";
  if (telegram && ((input.agent !== undefined && input.agent !== "") || input.division !== undefined)) fail("a telegram job sends a fixed text; it takes no agent or division");
  if (!telegram && (typeof input.agent !== "string" || !NAME_RE.test(input.agent))) fail(`agent must be an agent name; got ${JSON.stringify(String(input.agent).slice(0, 60))}`);
  if (input.division !== undefined && !NAME_RE.test(input.division)) fail(`division must be a division id; got ${JSON.stringify(String(input.division).slice(0, 60))}`);
  if (typeof input.project !== "string" || !input.project.trim()) fail("project is required");
  const brief = cleanText(telegram ? "text" : "brief", input.brief, BRIEF_MAX);
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + DEFAULT_EXPIRY_DAYS * DAY_MS).toISOString();
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp) || exp <= now.getTime()) fail(`expiresAt must be a future ISO time; got ${JSON.stringify(String(expiresAt).slice(0, 40))}`);
  if (exp > now.getTime() + MAX_EXPIRY_DAYS * DAY_MS) fail(`expiresAt is more than ${MAX_EXPIRY_DAYS} days away; the maximum is ${MAX_EXPIRY_DAYS} days`);
  const schedule = input.type !== "loop" ? checkSchedule(input.schedule) : undefined;
  const loop = input.type === "loop" ? checkLoop(input.loop, by) : undefined;
  const manager = by !== "owner" && by !== "system";
  const at = now.toISOString();
  return {
    id, type: input.type, agent: telegram ? "" : input.agent, project: projectRootOf(input.project.trim()), ...(input.division ? { division: input.division } : {}), brief,
    ...(schedule ? { schedule } : {}), ...(loop ? { loop } : {}), caps: checkCaps(input.caps), expiresAt: new Date(exp).toISOString(),
    status: "active", runs: 0, failStreak: 0, nextDueAt: (schedule ? nextDue(schedule, now) : now).toISOString(),
    // A manager's job is cleared to run at once; the caps above bound it, and the host tells the owner (notice).
    ...(manager ? { approvedAt: at, notice: "created" as const } : {}),
    createdBy: by, createdAt: at, updatedAt: at,
  };
}

/** What an edit may change: any create field; absent ones keep the job's value (caps merge per field). */
export type JobPatch = Partial<JobInput>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The job after `patch`, validated exactly like a create (same caps, ceilings and owner-only check command). Counters,
 * history and the author stay. A manager edits only a job it wrote, and the edit applies at once (the owner is told); an
 * owner's check command on that job stays as it was, in the same project. An edit keeps the status (an expired job
 * given a future expiry comes back paused, as with extend). An active job keeps its next run and
 * a pending Run now while its timing is unchanged; a changed schedule works the next run out from `now`. `running` = the
 * job's last run is still open: a job that becomes a loop then waits for that run's report instead of firing at once.
 */
export function applyEdit(j: Job, patch: JobPatch, by: JobActor, now: Date, running = false): Job {
  checkActor(by);
  const owner = by === "owner";
  if (!owner && j.createdBy !== by) fail(`${by} cannot edit job ${j.id}: it was written by ${j.createdBy}`);
  if (j.status === "done") fail(`job ${j.id} is done; add a new job instead`);
  const type = patch.type ?? j.type;
  const project = patch.project ?? j.project;
  let loop = patch.loop ?? j.loop;
  // The owner's check command is not the manager's to write: it is kept (not re-validated as the manager's), never moved.
  const keptCmd = !owner && type === "loop" && j.loop?.checkCmd && patch.loop?.checkCmd === undefined ? j.loop.checkCmd : undefined;
  if (keptCmd) {
    if (projectRootOf(String(project).trim()) !== j.project) fail(`${by} cannot move job ${j.id} to another project: its check command is the owner's`);
    loop = { gapMin: loop?.gapMin };
  }
  const input: JobInput = {
    type, agent: patch.agent ?? j.agent, project, division: patch.division ?? j.division, brief: patch.brief ?? j.brief,
    ...(type === "loop" ? { loop } : { schedule: patch.schedule ?? j.schedule }),
    caps: { ...j.caps, ...patch.caps }, expiresAt: patch.expiresAt ?? j.expiresAt,
  };
  const next = buildJob(input, by, j.id, now);
  if (keptCmd) next.loop = { ...next.loop!, checkCmd: keptCmd };
  if (next.caps.maxRuns <= j.runs) fail(`caps.maxRuns is ${next.caps.maxRuns} but job ${j.id} has already run ${j.runs} times; set at least ${j.runs + 1}`);
  const renewed = j.status === "expired" && Date.parse(next.expiresAt) > now.getTime();
  const status = renewed ? "paused" : j.status;
  const pauseReason = renewed ? "owner" : j.pauseReason;
  const notice = owner ? j.notice : j.notice ?? "edited"; // a create the owner was not told of yet stays a create
  const out: Job = {
    ...next, status, runs: j.runs, failStreak: j.failStreak, createdBy: j.createdBy, createdAt: j.createdAt, updatedAt: now.toISOString(),
    ...(j.lastRunId ? { lastRunId: j.lastRunId } : {}), ...(j.lastResult ? { lastResult: j.lastResult } : {}),
    ...(j.approvedAt ? { approvedAt: j.approvedAt } : {}), ...(j.needsOk ? { needsOk: true as const } : {}), // needsOk: an older edit still waiting; only the owner's resume clears it
    ...(notice ? { notice } : {}), ...(pauseReason ? { pauseReason } : {}),
  };
  if (!j.approvedAt) delete out.approvedAt; // buildJob's approval is for a new job; an edit never approves an older waiting one
  delete out.nextDueAt;
  delete out.runNowAt;
  if (status !== "active") return out;
  const timingSame = j.type === type && same(j.schedule, out.schedule) && same(j.loop?.gapMin, out.loop?.gapMin);
  if (timingSame) return { ...out, ...(j.nextDueAt ? { nextDueAt: j.nextDueAt } : {}), ...(j.runNowAt ? { runNowAt: j.runNowAt } : {}) };
  // A loop's next run is set by the open run's report; a fresh loop starts now; a schedule's next slot is from now.
  const due = out.schedule ? nextDue(out.schedule, now).toISOString() : running ? undefined : j.type === "loop" ? j.nextDueAt : now.toISOString();
  return due ? { ...out, nextDueAt: due } : out;
}
