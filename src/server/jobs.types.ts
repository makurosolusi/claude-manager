import type { AskCheck, Job, JobRun } from "../jobs/job.types.ts";

/** `POST /api/jobs/check`: what the card's choices need on this computer. */
export interface JobCheckResponse { checks: AskCheck[] }

/** A job as the dashboard shows it: the record plus what the page would otherwise have to work out. */
export interface JobView extends Job {
  /** USD the job's runs recorded today (UTC day, the host's own day for the cap); runs without a cost count 0. */
  spentToday: number;
  /** An older manager-made job that is still paused until the owner resumes it. */
  waitingForOk: boolean;
  /** The job's newest run (its latest state), when it has run. */
  lastRun?: JobRun;
}
/** A job write's answer; Run now adds `ran` (the host ran the job at once) and a `note` when it could not, cancel adds `cancelled`. */
export interface JobWriteResponse { job: JobView; ran?: boolean; note?: string; cancelled?: boolean }
export interface JobListResponse { items: JobView[]; next?: number }
/** A run row; `text` is the kept answer of a run with `answer`, left out in privacy mode. */
export type JobRunRow = JobRun & { text?: string };
/** `left`: older runs after this page (of the newest 200 the ledger keeps per read); `next` is the `before` that fetches them. */
export interface JobRunsResponse { items: JobRunRow[]; left: number; next?: number }
