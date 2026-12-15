// The task system's shapes, shared by the host, the server and the web. Types and constants only, no node imports.
import type { ChannelOrigin } from "../telegram/telegram.types.ts";
import type { ReportStatus, ResolveHow } from "../verify/verify.types.ts";

/** Where a task stands. Tasks are never deleted: a dropped task is `cancelled`. */
export type TaskStatus = "backlog" | "todo" | "in_progress" | "review" | "done" | "blocked" | "cancelled";
export const TASK_STATUSES: readonly TaskStatus[] = ["backlog", "todo", "in_progress", "review", "done", "blocked", "cancelled"];
/** Statuses that are still open (not done, not cancelled). */
export const OPEN_STATUSES: readonly TaskStatus[] = ["backlog", "todo", "in_progress", "review", "blocked"];
export const isOpen = (s: TaskStatus): boolean => s !== "done" && s !== "cancelled";

/** Who made the task: the manager's TaskCreate, the brain's task list, the owner's Tasks page, or an auto-created one for an unlinked worker launch. */
export type TaskSource = "manager" | "brain" | "owner" | "auto";
/** 0 urgent, 1 high, 2 normal (default), 3 low. */
export type TaskPriority = 0 | 1 | 2 | 3;
export const PRIORITY_LABELS: Readonly<Record<TaskPriority, string>> = { 0: "urgent", 1: "high", 2: "normal", 3: "low" };
export const DEFAULT_PRIORITY: TaskPriority = 2;

/** How a worker run was tied to its task: `task: T-n`/`#n` in the brief, the TaskUpdate owner name, word containment, or auto-created. */
export type RunLink = "explicit" | "owner" | "fuzzy" | "auto";
export type RunOutcome = "verified" | "unverified" | "partial" | "failed" | "stalled" | "stopped";
export type HistoryKind = "created" | "status" | "field" | "link" | "run" | "comment" | "held";

/** One task row. Times are epoch milliseconds. `scope` = `<managerId>:<epoch>` for mirrored rows, the project key for brain rows. */
export interface Task {
  id: number;
  parentId: number | null;
  project: string;
  cwd: string;
  managerId: string | null;
  scope: string;
  title: string;
  body: string;
  status: TaskStatus;
  /** Why it is blocked, held or partial (≤ WHY_MAX), else null. */
  why: string | null;
  priority: TaskPriority;
  source: TaskSource;
  extId: string | null;
  assigneeName: string | null;
  assigneeRole: string | null;
  assigneeModel: string | null;
  estMin: number | null;
  estTokens: number | null;
  branch: string | null;
  /** Done with a labelled-unverified report. */
  unverified: boolean;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  doneAt: number | null;
  /** The Telegram chat it was promised in (made during a Telegram-followed turn); its completion is sent there. */
  origin?: ChannelOrigin | null;
}

/** A run's verification snapshot (task_runs.evidence), refreshed while the run is open and frozen at done: verify records are swept after 7 days. */
export interface RunEvidence {
  label: string;
  status: ReportStatus | null;
  need: "none" | "verify";
  resolved?: { how: ResolveHow; at: string; ref: string };
  commits: string[];
  files: string[];
}

/** One worker run linked to a task. `runKey` = the Agent toolUseId, else the worker's task id. */
export interface TaskRun {
  managerId: string;
  runKey: string;
  taskId: number;
  agentId: string | null;
  name: string | null;
  role: string;
  model: string | null;
  /** The workerList status last seen. */
  wstatus: string;
  link: RunLink;
  rid: string | null;
  outcome: RunOutcome | null;
  commits: string[];
  evidence: RunEvidence | null;
  startedAt: number;
  endedAt: number | null;
  tokens: number | null;
}

/** One append-only history row. `by` = `host`, `manager:<id8>`, `brain` or `owner:<deviceId|loopback>`. A bounce is a status row with why = BOUNCE_WHY. */
export interface TaskHistory {
  id: number;
  taskId: number;
  at: number;
  by: string;
  kind: HistoryKind;
  field: string | null;
  old: string | null;
  new: string | null;
  why: string | null;
  ref: string | null;
}

/** A list row: the task plus its aggregates. */
export interface TaskListItem extends Task {
  runs: number;
  tokens: number | null;
  subtasks: number;
  /** The runs' worker agent ids (host side); empty when one of them also ran another task. The dashboard API swaps them for `costUsd`. */
  agentIds?: string[];
  /** USD of every request of the task's runs, from the usage pricing; null when a run is unpriced or not ingested yet. */
  costUsd?: number | null;
}

export type TaskCounts = Record<TaskStatus, number>;

/** One page of `tasks.list`; `next` is the cursor `"<updatedAt>:<id>"` of the following page, null at the end. */
export interface TaskPage {
  items: TaskListItem[];
  next: string | null;
  counts: TaskCounts;
}

/** A run's evidence as the drawer shows it. */
export interface TaskEvidence extends RunEvidence {
  rid: string;
}

/** `tasks.get`: the task with its subtasks, a history page (newest first), runs and evidence. */
export interface TaskDetail {
  task: Task;
  subtasks: Task[];
  history: TaskHistory[];
  /** Pass as `historyBefore` for the next page; null when there is none. */
  historyNext: number | null;
  runs: TaskRun[];
  evidence: TaskEvidence[];
  /** Times it was sent back (all of its history, as analytics counts them), not only the history page shown. */
  bounces: number;
}

/** Time and tokens of one task (§13). Minutes are whole. */
export interface TaskCost {
  id: number;
  title: string;
  status: TaskStatus;
  estMin: number | null;
  runs: number;
  workMin: number | null;
  wallMin: number | null;
  tokens: number | null;
  bounces: number;
}

/** Run results per role and model; the eval's input. */
export interface RoleStats {
  role: string;
  model: string | null;
  runs: number;
  verified: number;
  failed: number;
  bounced: number;
  successPct: number | null;
  avgTokens: number | null;
  avgMin: number | null;
}

export interface TaskAnalytics {
  since: number;
  tasks: TaskCost[];
  roles: RoleStats[];
}

/** A remote machine's open tasks (`tasks.digest`), at most DIGEST_OPEN_MAX. */
export interface TaskDigest {
  at: number;
  counts: TaskCounts;
  open: Pick<Task, "id" | "title" | "status" | "priority" | "project" | "managerId" | "assigneeName" | "why" | "updatedAt">[];
}

/** History `why` of a status row that counts as a bounce. */
export const BOUNCE_WHY = "bounce";
export const TASK_TITLE_MAX = 200;
export const TASK_BODY_MAX = 4000;
export const TASK_COMMENT_MAX = 2000;
/** Longest `why`. */
export const WHY_MAX = 120;
export const TASKS_PAGE_DEFAULT = 50;
export const TASKS_PAGE_MAX = 200;
export const HISTORY_PAGE = 50;
export const DIGEST_OPEN_MAX = 50;
/** Containment of a task title in a launch's text needed for a fuzzy link (§18.3). */
export const FUZZY_MIN = 0.6;
/** Only tasks updated within this window are fuzzy candidates. */
export const FUZZY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Characters of the brief read for linking. */
export const LINK_BRIEF_CHARS = 300;
/** A Review task older than this shows "merge not detected". */
export const REVIEW_STALE_MS = 24 * 60 * 60 * 1000;
export const TASKS_TICK_MS = 10_000;

/** `T-<id>`, the id people see. */
export const taskRef = (id: number): string => `T-${id}`;
/** The id in `T-42` (case-insensitive), or null. */
export function parseTaskRef(ref: string): number | null {
  const m = /^T-(\d+)$/i.exec(ref.trim());
  return m ? Number(m[1]) : null;
}
/** Zero counts for every status. */
export const emptyCounts = (): TaskCounts => ({ backlog: 0, todo: 0, in_progress: 0, review: 0, done: 0, blocked: 0, cancelled: 0 });
