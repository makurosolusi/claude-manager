export const JOB_TYPES = ["schedule", "loop"] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const JOB_STATUSES = ["active", "paused", "done", "expired", "deleted"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type PauseReason = "owner" | "errors" | "budget" | "manager-missing";
export type RunStatus = "running" | "ok" | "failed" | "timeout" | "skipped";

/** `owner`, `manager:<id>`, or `system` (the host's own tick). */
export type JobActor = string;

export interface JobSchedule { every?: number; at?: string; days?: number[]; tz: string }
export interface JobLoop { checkCmd?: string; gapMin: number }
export interface JobCaps { maxRuns: number; maxRuntimeMin: number; usdPerDay: number; failPause: number }

export interface Job {
  id: string; // "j<n>"
  type: JobType;
  agent: string;
  project: string;
  division?: string;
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
}

export interface JobPage { items: Job[]; next?: number }
