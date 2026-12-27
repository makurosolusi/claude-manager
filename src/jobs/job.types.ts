/**
 * `telegram`: on its schedule the host sends `brief` (the text) to the owner's paired Telegram; no agent, no model.
 * `ask`: `brief` is one sentence of the owner, run as it is (docs/plans/schedule-one-sentence.md).
 */
export const JOB_TYPES = ["schedule", "loop", "telegram", "ask"] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const JOB_STATUSES = ["active", "paused", "done", "expired", "deleted"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type PauseReason = "owner" | "errors" | "budget" | "manager-missing" | "draft";
export const ASK_DELIVERIES = ["telegram", "app"] as const;
export type AskDeliver = (typeof ASK_DELIVERIES)[number];
export const ASK_NEEDS = ["web", "project", "app"] as const;
export type AskNeed = (typeof ASK_NEEDS)[number];
export const ASK_MISSING = ["claude", "telegram", "project"] as const;
export type AskMissing = (typeof ASK_MISSING)[number];
/** `saved: false`: tried but not saved; `saved: true`: saved, and turns itself on once nothing is `missing`. */
export interface JobDraft { missing: AskMissing[]; saved: boolean }
export type RunSent = "queued" | "off" | "refused";
export type JobNotice = "created" | "edited";
export type RunStatus = "running" | "ok" | "failed" | "timeout" | "skipped";

/** `owner`, `manager:<id>`, or `system` (the host's own tick). */
export type JobActor = string;

/** `more`: other times on the same days; `monthDay` is clamped to the month's last day; `on` is one date, one run. Only ask jobs have these three. */
export interface JobSchedule { every?: number; at?: string; days?: number[]; more?: string[]; monthDay?: number; on?: string; tz: string }
export interface JobLoop { checkCmd?: string; gapMin: number }
export interface JobCaps { maxRuns: number; maxRuntimeMin: number; usdPerDay: number; failPause: number }

export interface Job {
  id: string; // "j<n>"
  type: JobType;
  /** Empty for a telegram or ask job. */
  agent: string;
  /** Empty only for an ask job: Central. */
  project: string;
  division?: string;
  /** The agent's brief, the text a telegram job sends, or an ask job's sentence. */
  brief: string;
  title?: string;
  deliver?: AskDeliver;
  needs?: AskNeed[];
  draft?: JobDraft;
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
  /** The full answer is kept in its own file (job.answer.ts). */
  answer?: true;
  /** Where an ask run's answer goes, fixed when it starts: a later change of the job sends no older answer. */
  deliver?: AskDeliver;
  sent?: RunSent;
}

export type AskReading =
  | { title: string; schedule: JobSchedule; deliver: AskDeliver; needs: AskNeed[]; project: string; note?: string }
  | { cannot: { what: string; nearest?: string } };
export interface AskCheck { need: "claude" | "web" | "telegram" | "project"; ok: boolean; name?: string }

/** An ask job never expires and has no run limit; its stored `expiresAt` and `caps.maxRuns` are never acted on. */
export const isEndless = (j: Pick<Job, "type">): boolean => j.type === "ask";

export interface JobPage { items: Job[]; next?: number }

const SUBJECT_CHARS = 40;
/** What a job runs, for lists: its agent, an ask job's title, or else the text (telegram, untitled ask) quoted and clipped. */
export const jobSubject = (j: Pick<Job, "type" | "agent" | "brief" | "title">, max = SUBJECT_CHARS): string => {
  if (j.type !== "telegram" && j.type !== "ask") return j.agent;
  return j.title ?? JSON.stringify(j.brief.length > max ? `${j.brief.slice(0, max - 1)}…` : j.brief);
};

/** A job of the older kind (made before manager jobs started at once) still paused for the owner's OK. */
export const isWaitingForOk = (j: Job): boolean =>
  j.status === "paused" && j.pauseReason === "owner" && (j.needsOk === true || (j.createdBy.startsWith("manager:") && j.runs === 0 && !j.approvedAt));
