/** `telegram`: on its schedule the host sends `brief` (the text) to the owner's paired Telegram; no agent, no model. */
export const JOB_TYPES = ["schedule", "loop", "telegram"] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const JOB_STATUSES = ["active", "paused", "done", "expired", "deleted"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type PauseReason = "owner" | "errors" | "budget" | "manager-missing";
export type JobNotice = "created" | "edited";
export type RunStatus = "running" | "ok" | "failed" | "timeout" | "skipped";

/** `owner`, `manager:<id>`, or `system` (the host's own tick). */
export type JobActor = string;

export interface JobSchedule { every?: number; at?: string; days?: number[]; tz: string }
export interface JobLoop { checkCmd?: string; gapMin: number }
export interface JobCaps { maxRuns: number; maxRuntimeMin: number; usdPerDay: number; failPause: number }

export interface Job {
  id: string; // "j<n>"
  type: JobType;
  /** Empty for a telegram job. */
  agent: string;
  project: string;
  division?: string;
  /** The agent's brief, or the text a telegram job sends. */
  brief: string;
  schedule?: JobSchedule;
  loop?: JobLoop;
  caps: JobCaps;
  expiresAt: string;
  status: JobStatus;
  pauseReason?: PauseReason;
  runs: number;
  failStreak: number;
  nextDueAt?: string;
  lastRunId?: string;
  lastResult?: string;
  createdBy: JobActor;
  /** Set when the job was cleared to run: at creation for a manager's job (it starts at once), at the owner's first resume for a job of the older wait-for-OK kind. */
  approvedAt?: string;
  /** Only jobs a manager edited before manager jobs started at once: they still wait for the owner's resume. */
  needsOk?: true;
  /** A manager made or changed this job and the owner has not been told yet; the host's tick tells them, then clears it. */
  notice?: JobNotice;
  /** Set by Run now: the due time the host's boot rebase keeps (no catch-up does not apply); cleared when a run starts. */
  runNowAt?: string;
  /** The failed run that waits for its one automatic retry; until then it counts and shows nowhere but in the history. */
  retryOf?: string;
  createdAt: string;
  updatedAt: string;
}

export interface JobRun {
  id: string; // "r<n>"
  jobId: string;
  n: number;
  managerId: string;
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  summary?: string;
  costUsd?: number;
  check?: { exit: number; ms: number };
  /** Set on an automatic retry: the failed run it tries again. */
  retryOf?: string;
}

export interface JobPage { items: Job[]; next?: number }

const SUBJECT_CHARS = 40;
/** What a job runs, for lists: its agent, or a telegram job's text, quoted and clipped. */
export const jobSubject = (j: Pick<Job, "type" | "agent" | "brief">, max = SUBJECT_CHARS): string =>
  j.type === "telegram" ? JSON.stringify(j.brief.length > max ? `${j.brief.slice(0, max - 1)}…` : j.brief) : j.agent;

/** A job of the older kind (made before manager jobs started at once) still paused for the owner's OK. */
export const isWaitingForOk = (j: Job): boolean =>
  j.status === "paused" && j.pauseReason === "owner" && (j.needsOk === true || (j.createdBy.startsWith("manager:") && j.runs === 0 && !j.approvedAt));
