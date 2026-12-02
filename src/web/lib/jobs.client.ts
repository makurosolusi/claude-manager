import { DAY_MS, DEFAULT_CAPS, CAP_CEILINGS, DEFAULT_EXPIRY_DAYS } from "../../jobs/job.limits.ts";
import type { JobRun, JobType } from "../../jobs/job.types.ts";
import type { JobListResponse, JobRunsResponse, JobView } from "../../server/jobs.types.ts";
import { daysLabel, whenLabel } from "../../commands/job.format.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fmtRelative, fmtTime } from "./format.ts";
import type { ToneKey } from "./color.tokens.ts";

export const JOBS_PATH = "/api/jobs";
export { DEFAULT_CAPS, CAP_CEILINGS, DEFAULT_EXPIRY_DAYS, daysLabel, whenLabel };
export type { JobRun, JobView };

export const fetchJobs = (before?: number) => getJson<JobListResponse>(JOBS_PATH, { before });
export const fetchJobRuns = (id: string, before?: number) => getJson<JobRunsResponse>(`${JOBS_PATH}/${id}/runs`, { before });
/** One write to /api/jobs; the store has no etag, so If-Match is the wildcard the header check needs. */
export const writeJob = (method: "POST" | "DELETE", path: string, body?: unknown) => sendJson<{ job: JobView }>(method, path, body, "*");

export const TYPE_LABEL: Record<JobType, string> = { schedule: "Schedule", loop: "Loop" };

/** The job's state in words and a tone; a manager's new job says it waits for the owner. */
export function statusOf(j: JobView): { text: string; tone: ToneKey } {
  if (j.waitingForOk) return { text: "Waiting for your OK", tone: "warning" };
  if (j.status === "paused") {
    const why = { owner: "paused", errors: "paused: errors", budget: "paused: budget", "manager-missing": "paused: no manager" }[j.pauseReason ?? "owner"];
    return { text: why, tone: j.pauseReason === "owner" || !j.pauseReason ? "neutral" : "danger" };
  }
  if (j.status === "active") return { text: "Active", tone: "success" };
  return { text: j.status === "done" ? "Done" : j.status === "expired" ? "Expired" : "Deleted", tone: "neutral" };
}

/** "in 5m", "in 3h", "in 2d"; "due" when the time has passed; "—" when there is none. */
export function fmtNext(iso: string | undefined, now: number): string {
  if (!iso) return "—";
  const ahead = Date.parse(iso) - now;
  if (ahead <= 0) return "due";
  const MIN = 60_000, HOUR = 60 * MIN;
  return ahead < HOUR ? `in ${Math.max(1, Math.floor(ahead / MIN))}m` : ahead < DAY_MS ? `in ${Math.floor(ahead / HOUR)}h` : `in ${Math.floor(ahead / DAY_MS)}d`;
}
export { fmtRelative, fmtTime };

/** "$0.40 of $1" spend today against the cap. */
export const spendText = (j: Pick<JobView, "spentToday" | "caps">): string => `$${j.spentToday.toFixed(2)} of $${j.caps.usdPerDay}`;

/** How a run took, "3m" or "—" while it runs. */
export function runTook(r: JobRun): string {
  if (!r.endedAt) return r.status === "running" ? "running" : "—";
  const min = Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60_000);
  return min < 1 ? "<1m" : `${min}m`;
}

export type SchedulePreset = "daily" | "weekdays" | "hours" | "custom";
export const PRESET_LABEL: Record<SchedulePreset, string> = { daily: "Every day at…", weekdays: "Weekdays at…", hours: "Every N hours", custom: "Advanced" };
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** What the New job form holds; every text field is a string as typed. */
export interface JobForm {
  type: JobType; agent: string; project: string; brief: string;
  preset: SchedulePreset; at: string; hours: string; everyMin: string; days: number[];
  checkCmd: string; gap: string;
  maxRuns: string; maxRuntimeMin: string; usdPerDay: string; failPause: string; expiresDays: string;
}
export const EMPTY_FORM: JobForm = {
  type: "schedule", agent: "", project: "", brief: "", preset: "daily", at: "09:00", hours: "1", everyMin: "30", days: [],
  checkCmd: "", gap: "5",
  maxRuns: String(DEFAULT_CAPS.maxRuns), maxRuntimeMin: String(DEFAULT_CAPS.maxRuntimeMin), usdPerDay: String(DEFAULT_CAPS.usdPerDay), failPause: String(DEFAULT_CAPS.failPause), expiresDays: String(DEFAULT_EXPIRY_DAYS),
};
const WEEKDAYS = [1, 2, 3, 4, 5];
const MIN_PER_HOUR = 60;

/** The POST body of a form; the server (the store) is the one that checks the numbers against the limits. */
export function jobBody(f: JobForm, now: number = Date.now()): Record<string, unknown> {
  const n = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const schedule = f.preset === "hours" ? { every: n(f.hours) * MIN_PER_HOUR }
    : f.preset === "custom" ? (f.everyMin.trim() ? { every: n(f.everyMin) } : { at: f.at, ...(f.days.length ? { days: f.days } : {}) })
    : { at: f.at, ...(f.preset === "weekdays" ? { days: WEEKDAYS } : {}) };
  return {
    type: f.type, agent: f.agent, project: f.project, brief: f.brief,
    ...(f.type === "schedule" ? { schedule } : { loop: { ...(f.checkCmd.trim() ? { checkCmd: f.checkCmd.trim() } : {}), gapMin: n(f.gap) } }),
    caps: { maxRuns: n(f.maxRuns), maxRuntimeMin: n(f.maxRuntimeMin), usdPerDay: n(f.usdPerDay), failPause: n(f.failPause) },
    expiresAt: new Date(now + n(f.expiresDays) * DAY_MS).toISOString(),
  };
}

/** The ceilings an owner can raise a cap to, in words. */
export const capsHint = (): string => `Most you can set: ${CAP_CEILINGS.maxRuns} runs, ${CAP_CEILINGS.maxRuntimeMin} min each, $${CAP_CEILINGS.usdPerDay} a day, pause after ${CAP_CEILINGS.failPause} failures.`;

const EXTEND_DAYS = 7;
/** Runs a row action against the API. */
export const jobAction = (a: "pause" | "resume" | "extend" | "delete", id: string) =>
  a === "delete" ? writeJob("DELETE", `${JOBS_PATH}/${id}`) : writeJob("POST", `${JOBS_PATH}/${id}/${a}`, a === "extend" ? { days: EXTEND_DAYS } : {});

/** "Schedule: Mon-Fri 09:00" or "Loop until `bun test` passes, gap 5m". */
export const kindLabel = (j: Pick<JobView, "type" | "schedule" | "loop">): string => (j.type === "loop" ? whenLabel(j).replace(/^./, (c) => c.toUpperCase()) : `${TYPE_LABEL[j.type]}: ${whenLabel(j)}`);
