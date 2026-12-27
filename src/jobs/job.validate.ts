import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { projectRootOf } from "../host/pins.ts";
import { withoutCentral } from "./job.central.ts";
import {
  ASK_CAPS, ASK_LONG_RUNTIME_MIN, ASK_MORE_TIMES_MAX, BRIEF_MAX, CAP_CEILINGS, CHECK_CMD_MAX, DAY_MS, DEFAULT_CAPS,
  DEFAULT_EXPIRY_DAYS, MAX_EXPIRY_DAYS, MIN_EVERY_MIN, MIN_GAP_MIN, TITLE_MAX, TITLE_MIN,
} from "./job.limits.ts";
import { AT_RE, localTimeZone, nextDue, validTimeZone } from "./job.next.ts";
import {
  ASK_DELIVERIES, ASK_MISSING, ASK_NEEDS, isEndless, JOB_TYPES,
  type AskDeliver, type AskMissing, type AskNeed, type Job, type JobActor, type JobCaps, type JobDraft, type JobLoop, type JobSchedule, type JobType,
} from "./job.types.ts";

export interface JobInput {
  type: JobType;
  agent: string;
  project: string;
  division?: string;
  brief: string;
  schedule?: Omit<JobSchedule, "tz"> & { tz?: string };
  loop?: { checkCmd?: string; gapMin?: number };
  caps?: Partial<JobCaps>;
  /** ISO time; default now + 7 days. */
  expiresAt?: string;
  /** These four are an ask job's; other types ignore them. */
  title?: string;
  deliver?: AskDeliver;
  needs?: AskNeed[];
  draft?: JobDraft;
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

/** A list holding only `allowed` values, without duplicates. */
function listOf<T extends string>(field: string, v: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(v) || v.some((x) => !allowed.includes(x as T))) return fail(`${field} must list only: ${allowed.join(", ")}; got ${JSON.stringify(v)?.slice(0, 80)}`);
  return [...new Set(v as T[])];
}

export const checkMissing = (v: unknown): AskMissing[] => listOf("draft.missing", v, ASK_MISSING);

const askRuntimeMin = (needs: readonly AskNeed[] = []) => (needs.includes("project") || needs.includes("app") ? ASK_LONG_RUNTIME_MIN : ASK_CAPS.maxRuntimeMin);

/** The fields only an ask job has. */
function askFields(input: JobInput): Pick<Job, "title" | "deliver" | "needs" | "draft"> {
  const title = input.title === undefined ? undefined : cleanText("title", input.title, TITLE_MAX);
  if (title !== undefined && title.length < TITLE_MIN) fail(`title must be ${TITLE_MIN} to ${TITLE_MAX} characters; got ${JSON.stringify(title)}`);
  const deliver = input.deliver ?? "app";
  if (!ASK_DELIVERIES.includes(deliver)) fail(`deliver must be one of: ${ASK_DELIVERIES.join(", ")}; got ${JSON.stringify(deliver)}`);
  const d = input.draft;
  if (d !== undefined && typeof d?.saved !== "boolean") fail("draft.saved must be true or false");
  return {
    ...(title ? { title } : {}), deliver, needs: listOf("needs", input.needs ?? [], ASK_NEEDS),
    ...(d ? { draft: { missing: checkMissing(d.missing ?? []), saved: d.saved } } : {}),
  };
}

function checkCaps(c: Partial<JobCaps> = {}, defaults: JobCaps = DEFAULT_CAPS): JobCaps {
  const usd = c.usdPerDay ?? defaults.usdPerDay;
  if (typeof usd !== "number" || !(usd > 0)) fail(`caps.usdPerDay must be above 0; got ${JSON.stringify(usd)}`);
  if (usd > CAP_CEILINGS.usdPerDay) fail(`caps.usdPerDay is ${usd}; the maximum is ${CAP_CEILINGS.usdPerDay}`);
  return {
    maxRuns: int("caps.maxRuns", c.maxRuns ?? defaults.maxRuns, 1, CAP_CEILINGS.maxRuns),
    maxRuntimeMin: int("caps.maxRuntimeMin", c.maxRuntimeMin ?? defaults.maxRuntimeMin, 1, CAP_CEILINGS.maxRuntimeMin),
    usdPerDay: usd,
    failPause: int("caps.failPause", c.failPause ?? defaults.failPause, 1, CAP_CEILINGS.failPause),
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

/** An ask job's `more`, `monthDay` and `on`, each on top of `at`. */
function askTiming(s: NonNullable<JobInput["schedule"]>, days: number[]): Pick<JobSchedule, "more" | "monthDay" | "on"> {
  const more = s.more ?? [];
  if (!Array.isArray(more) || more.some((t) => typeof t !== "string" || !AT_RE.test(t))) fail(`schedule.more must list times such as 17:00; got ${JSON.stringify(s.more)?.slice(0, 80)}`);
  if (more.length > ASK_MORE_TIMES_MAX) fail(`schedule.more has ${more.length} times; the maximum is ${ASK_MORE_TIMES_MAX}`);
  const extra = [...new Set(more)].filter((t) => t !== s.at).sort();
  if (s.monthDay !== undefined && (!Number.isInteger(s.monthDay) || s.monthDay < 1 || s.monthDay > 31)) fail(`schedule.monthDay must be a whole number from 1 to 31; got ${JSON.stringify(s.monthDay)}`);
  if (s.monthDay !== undefined && days.length) fail("schedule.monthDay and schedule.days can't both be set");
  if (s.on !== undefined && !isDate(s.on)) fail(`schedule.on must be a date such as 2026-12-28; got ${JSON.stringify(s.on)}`);
  if (s.on !== undefined && (extra.length || days.length || s.monthDay !== undefined)) fail("schedule.on is one run: it takes only schedule.at, not more, days or monthDay");
  return { ...(extra.length ? { more: extra } : {}), ...(s.monthDay === undefined ? {} : { monthDay: s.monthDay }), ...(s.on === undefined ? {} : { on: s.on }) };
}

function checkSchedule(s: JobInput["schedule"], ask: boolean): JobSchedule {
  if (!s) return fail("a schedule job needs a schedule");
  if ((s.every === undefined) === (s.at === undefined)) fail('schedule needs exactly one of "every" (minutes) or "at" (HH:MM)');
  const tz = s.tz ?? localTimeZone();
  if (!validTimeZone(tz)) fail(`schedule.tz ${JSON.stringify(tz)} is not a time zone name such as Asia/Jakarta`);
  if (s.every !== undefined) {
    if (ask && (s.more !== undefined || s.monthDay !== undefined || s.on !== undefined)) fail("schedule.more, monthDay and on go with schedule.at, not every");
    if (typeof s.every !== "number" || !Number.isInteger(s.every) || s.every < MIN_EVERY_MIN) fail(`schedule.every must be a whole number of at least ${MIN_EVERY_MIN} minutes; got ${JSON.stringify(s.every)}`);
    return { every: s.every, tz };
  }
  if (!AT_RE.test(String(s.at))) fail(`schedule.at must look like 08:00; got ${JSON.stringify(s.at)}`);
  const days = s.days ?? [];
  if (!Array.isArray(days) || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) fail("schedule.days must list weekdays as numbers 0 (Sunday) to 6");
  return { at: s.at, ...(days.length ? { days: [...new Set(days)].sort() } : {}), ...(ask ? askTiming(s, days) : {}), tz };
}

function checkLoop(l: JobInput["loop"], by: JobActor): JobLoop {
  const gapMin = int("loop.gapMin", l?.gapMin ?? MIN_GAP_MIN, MIN_GAP_MIN, Number.MAX_SAFE_INTEGER);
  if (l?.checkCmd === undefined) return { gapMin };
  // The check runs a shell command in the project: only the owner writes one, so an agent can't plant a command.
  if (by !== "owner") fail("loop.checkCmd is owner-only: a manager cannot set a command the host will run");
  return { checkCmd: cleanText("loop.checkCmd", l.checkCmd, CHECK_CMD_MAX), gapMin };
}

/**
 * Validates `input` and builds the job (id given): it starts active at once, whoever made it; a manager's is flagged so
 * the host tells the owner. A draft (ask only) starts paused. `stored`: the schedule an edited job already has, which
 * may hold a one-time date that has passed.
 */
export function buildJob(raw: JobInput, by: JobActor, id: string, now: Date, stored?: JobSchedule): Job {
  const input = withoutCentral(raw);
  checkActor(by);
  if (!JOB_TYPES.includes(input.type)) fail(`type must be one of: ${JOB_TYPES.join(", ")}`);
  // A telegram job only sends its text and an ask job runs its sentence: no agent or division runs either.
  const telegram = input.type === "telegram";
  const ask = input.type === "ask";
  const hasAgent = (input.agent !== undefined && input.agent !== "") || input.division !== undefined;
  if (telegram && hasAgent) fail("a telegram job sends a fixed text; it takes no agent or division");
  if (ask && (hasAgent || input.loop !== undefined)) fail("an ask job runs its sentence; it takes no agent, division or loop");
  if (!telegram && !ask && (typeof input.agent !== "string" || !NAME_RE.test(input.agent))) fail(`agent must be an agent name; got ${JSON.stringify(String(input.agent).slice(0, 60))}`);
  if (input.division !== undefined && !NAME_RE.test(input.division)) fail(`division must be a division id; got ${JSON.stringify(String(input.division).slice(0, 60))}`);
  if (typeof input.project !== "string") fail('project must be a folder path, or "" for none');
  const asked = ask ? askFields(input) : {};
  const brief = cleanText(telegram ? "text" : "brief", input.brief, BRIEF_MAX);
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + DEFAULT_EXPIRY_DAYS * DAY_MS).toISOString();
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp) || exp <= now.getTime()) fail(`expiresAt must be a future ISO time; got ${JSON.stringify(String(expiresAt).slice(0, 40))}`);
  if (exp > now.getTime() + MAX_EXPIRY_DAYS * DAY_MS) fail(`expiresAt is more than ${MAX_EXPIRY_DAYS} days away; the maximum is ${MAX_EXPIRY_DAYS} days`);
  const schedule = input.type !== "loop" ? checkSchedule(input.schedule, ask) : undefined;
  const loop = input.type === "loop" ? checkLoop(input.loop, by) : undefined;
  const due = schedule ? nextDue(schedule, now) : now;
  if (schedule?.on && due <= now && !same(schedule, stored)) fail(`schedule.on ${schedule.on} at ${schedule.at} has already passed; pick a later time`);
  const manager = by !== "owner" && by !== "system";
  const at = now.toISOString();
  const project = input.project.trim();
  return {
    id, type: input.type, agent: telegram || ask ? "" : input.agent, project: project ? projectRootOf(project) : "", ...(input.division ? { division: input.division } : {}), brief, ...asked,
    ...(schedule ? { schedule } : {}), ...(loop ? { loop } : {}),
    caps: checkCaps(input.caps, ask ? { ...ASK_CAPS, maxRuntimeMin: askRuntimeMin(asked.needs) } : DEFAULT_CAPS), expiresAt: new Date(exp).toISOString(),
    runs: 0, failStreak: 0,
    // A manager's job is cleared to run at once; the caps above bound it, and the host tells the owner (notice). A draft runs nothing yet.
    ...(asked.draft ? { status: "paused" as const, pauseReason: "draft" as const } : { status: "active" as const, nextDueAt: due.toISOString(), ...(manager ? { approvedAt: at, notice: "created" as const } : {}) }),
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
  if (type !== j.type && (type === "ask" || j.type === "ask")) fail(`job ${j.id} is of type ${j.type}; add a new job to get a ${type} one`);
  const endless = isEndless(j);
  const was = withoutCentral(j);
  const project = patch.project ?? was.project;
  let loop = patch.loop ?? j.loop;
  // The owner's check command is not the manager's to write: it is kept (not re-validated as the manager's), never moved.
  const keptCmd = !owner && type === "loop" && j.loop?.checkCmd && patch.loop?.checkCmd === undefined ? j.loop.checkCmd : undefined;
  if (keptCmd) {
    if ((String(project).trim() ? projectRootOf(String(project).trim()) : "") !== was.project) fail(`${by} cannot move job ${j.id} to another project: its check command is the owner's`);
    loop = { gapMin: loop?.gapMin };
  }
  const caps: Partial<JobCaps> = { ...j.caps, ...patch.caps };
  // A run time that was only the default for the old needs follows the new ones.
  if (endless && patch.caps?.maxRuntimeMin === undefined && j.caps.maxRuntimeMin === askRuntimeMin(j.needs)) delete caps.maxRuntimeMin;
  const input: JobInput = {
    type, agent: patch.agent ?? j.agent, project, division: patch.division ?? j.division, brief: patch.brief ?? j.brief,
    ...(type === "loop" ? { loop } : { schedule: patch.schedule ?? j.schedule }),
    // An ask job's expiry is never acted on: a past one must not make the edit fail.
    caps, expiresAt: patch.expiresAt ?? (endless ? undefined : j.expiresAt),
    title: patch.title ?? j.title, deliver: patch.deliver ?? j.deliver, needs: patch.needs ?? was.needs,
  };
  const next = buildJob(input, by, j.id, now, j.schedule);
  if (keptCmd) next.loop = { ...next.loop!, checkCmd: keptCmd };
  if (endless && patch.expiresAt === undefined) next.expiresAt = j.expiresAt;
  if (!endless && next.caps.maxRuns <= j.runs) fail(`caps.maxRuns is ${next.caps.maxRuns} but job ${j.id} has already run ${j.runs} times; set at least ${j.runs + 1}`);
  const renewed = j.status === "expired" && Date.parse(next.expiresAt) > now.getTime();
  const status = renewed ? "paused" : j.status;
  const pauseReason = renewed ? "owner" : j.pauseReason;
  const notice = owner ? j.notice : j.notice ?? "edited"; // a create the owner was not told of yet stays a create
  const out: Job = {
    ...next, status, runs: j.runs, failStreak: j.failStreak, createdBy: j.createdBy, createdAt: j.createdAt, updatedAt: now.toISOString(),
    ...(j.lastRunId ? { lastRunId: j.lastRunId } : {}), ...(j.lastResult ? { lastResult: j.lastResult } : {}),
    ...(j.approvedAt ? { approvedAt: j.approvedAt } : {}), ...(j.needsOk ? { needsOk: true as const } : {}), // needsOk: an older edit still waiting; only the owner's resume clears it
    ...(notice ? { notice } : {}), ...(pauseReason ? { pauseReason } : {}), ...(j.draft ? { draft: j.draft } : {}),
  };
  if (!j.approvedAt) delete out.approvedAt; // buildJob's approval is for a new job; an edit never approves an older waiting one
  delete out.nextDueAt;
  delete out.runNowAt;
  // A tried draft keeps the run it was asked for: its timing only starts counting once saved.
  if (j.draft && j.runNowAt) return { ...out, nextDueAt: j.nextDueAt, runNowAt: j.runNowAt };
  if (status !== "active") return out;
  const timingSame = j.type === type && same(j.schedule, out.schedule) && same(j.loop?.gapMin, out.loop?.gapMin);
  if (timingSame) return { ...out, ...(j.nextDueAt ? { nextDueAt: j.nextDueAt } : {}), ...(j.runNowAt ? { runNowAt: j.runNowAt } : {}) };
  // A loop's next run is set by the open run's report; a fresh loop starts now; a schedule's next slot is from now.
  const due = out.schedule ? nextDue(out.schedule, now).toISOString() : running ? undefined : j.type === "loop" ? j.nextDueAt : now.toISOString();
  return due ? { ...out, nextDueAt: due } : out;
}
