import { DAY_MS } from "../../jobs/job.limits.ts";
import type { JobRun, JobType } from "../../jobs/job.types.ts";
import type { JobListResponse, JobRunsResponse, JobView } from "../../server/jobs.types.ts";
import { whenLabel } from "../../commands/job.format.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fmtRelative, fmtTime } from "./format.ts";
import type { ToneKey } from "./color.tokens.ts";

export const JOBS_PATH = "/api/jobs";
export type { JobRun, JobView };
export { jobSubject } from "../../jobs/job.types.ts";

export const fetchJobs = (before?: number) => getJson<JobListResponse>(JOBS_PATH, { before });
export const fetchJobRuns = (id: string, before?: number) => getJson<JobRunsResponse>(`${JOBS_PATH}/${id}/runs`, { before });
/** One write to /api/jobs; the store has no etag, so If-Match is the wildcard the header check needs. */
export const writeJob = (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => sendJson<{ job: JobView }>(method, path, body, "*");

export const TYPE_LABEL: Record<JobType, string> = { schedule: "Schedule", loop: "Loop", telegram: "Telegram" };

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

const EXTEND_DAYS = 7;
/** Runs a row action against the API. */
export const jobAction = (a: "pause" | "resume" | "extend" | "run" | "delete", id: string) =>
  a === "delete" ? writeJob("DELETE", `${JOBS_PATH}/${id}`) : writeJob("POST", `${JOBS_PATH}/${id}/${a}`, a === "extend" ? { days: EXTEND_DAYS } : {});

/** "Schedule: Mon-Fri 09:00" or "Loop until `bun test` passes, gap 5m". */
export const kindLabel = (j: Pick<JobView, "type" | "schedule" | "loop">): string => (j.type === "loop" ? whenLabel(j).replace(/^./, (c) => c.toUpperCase()) : `${TYPE_LABEL[j.type]}: ${whenLabel(j)}`);
