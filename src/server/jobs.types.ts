import type { Job, JobRun } from "../jobs/job.types.ts";

/** A job as the dashboard shows it: the record plus what the page would otherwise have to work out. */
export interface JobView extends Job {
  /** USD the job's runs recorded today (UTC day, the host's own day for the cap); runs without a cost count 0. */
  spentToday: number;
  /** An older manager-made job that is still paused until the owner resumes it. */
  waitingForOk: boolean;
}
export interface JobListResponse { items: JobView[]; next?: number }
export interface JobRunsResponse { items: JobRun[]; next?: number }
