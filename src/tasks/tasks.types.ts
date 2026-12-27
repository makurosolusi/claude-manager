// The task system's shapes, shared by the host, the server and the web. Types and constants only, no node imports.
import type { StepFrom } from "../board/board.types.ts";
import type { ProofList } from "../proofs/proofs.types.ts";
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
  /** Request, research, plan or step; null for a plain task. */
  kind?: TaskKind | null;
  /** The repo-relative doc path a research/plan/step row is indexed from (a step adds `#<key>`). */
  doc?: string | null;
  /** Once closed: one plain sentence for the owner, or a ResultCode the web words. Null while open. */
  result?: string | null;
}

/**
 * `result` of a close nobody described: merged = into another request; checked = its changes are in the main branch; answered =
 * the manager's answer in the chat; finished / dropped = by the app or a manager; *_by_you = the owner's own close.
 */
export const RESULT_CODES = ["merged", "checked", "answered", "finished", "dropped", "closed_by_you", "dropped_by_you"] as const;
export type ResultCode = (typeof RESULT_CODES)[number];

/** What a task is: null = a plain task, else an owner request, a research or plan document, a plan step, or a checklist line of a note (`item`). */
export type TaskKind = "request" | "research" | "plan" | "step" | "item";

/** Where an owner request stands: `open` until the manager files it. */
export type InboxState = "open" | "filed" | "merged" | "question" | "dropped";
export type InboxChannel = "web" | "telegram" | "backfill";

/** One owner message waiting to be filed (task_inbox). Not a board card. */
export interface InboxItem {
  id: number;
  managerId: string;
  project: string;
  cwd: string;
  channel: InboxChannel;
  msgUuid: string;
  text: string;
  at: number;
  state: InboxState;
  taskId: number | null;
  nudgedAt: number | null;
  filedAt: number | null;
  filedBy: string | null;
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
  /** When a resume last opened this run after it had ended; null or absent when never. */
  resumedAt?: number | null;
  /** A resume that named no task and may not move this one: the run is recorded, its start and end move no status. */
  aside?: boolean;
}

/** The helper's key behind a run's key: one resumed for another task has its run under `<first key>@T-<id>`. */
export const workerKeyOf = (runKey: string): string => runKey.replace(/@T-\d+$/, "");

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

/** The newest run of a task (latest start), for the live line on its card. */
export type TaskLastRun = Pick<TaskRun, "name" | "role" | "model" | "wstatus" | "startedAt" | "endedAt" | "outcome">;

/** An owner request, as requests.host.ts reads one (OWNER_REQUEST): in review it is its manager's to check, or his. */
export const isOwnRequest = (t: Pick<Task, "source" | "parentId" | "kind">): boolean => t.source === "owner" && t.parentId === null && (!t.kind || t.kind === "request");

/** A document or a note: it belongs to work and is none itself. */
export const isMaterial = (t: Pick<Task, "kind" | "source">): boolean => t.kind === "research" || t.kind === "plan" || t.source === "brain";

/** A list row: the task plus its aggregates. */
export interface TaskListItem extends Task {
  runs: number;
  tokens: number | null;
  subtasks: number;
  /** Of the subtasks, how many are done (plan progress). */
  subtasksDone: number;
  /** The runs' worker agent ids (host side); empty when one of them also ran another task. The dashboard API swaps them for `costUsd`. */
  agentIds?: string[];
  /** USD of every request of the task's runs, from the usage pricing; null when a run is unpriced or not ingested yet. */
  costUsd?: number | null;
  /** The newest run; null when the task has none. */
  lastRun?: TaskLastRun | null;
  /** Only with `requests: "hide"`; absent from an older host. */
  from?: StepFrom;
  /** Only on an owner request in review: whether it is his to check. Absent from an older host. */
  yourCheck?: boolean;
  /** In review with the owner's answer still open; absent otherwise. */
  waitsOnYou?: true;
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
  /** Pictures shared of it and its subtasks; absent from an older host, or when they could not be read. */
  proofs?: ProofList;
  /** Only on an owner request in review: whether it is his to check. Absent from an older host. */
  yourCheck?: boolean;
  /** In review with the owner's answer still open; absent otherwise. */
  waitsOnYou?: true;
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
/** The `why` prefix of a Review task whose guard still fails REVIEW_STUCK_MS after it last changed: "Not closed: merge not detected". */
export const STUCK_WHY = "Not closed";
export const TASK_TITLE_MAX = 200;
export const TASK_BODY_MAX = 4000;
export const TASK_COMMENT_MAX = 2000;
/** Longest `why`. */
export const WHY_MAX = 120;
/** Longest "what is not right yet": the owner writes it in his own words, and the manager gets all of it. */
export const REOPEN_WHY_MAX = 1000;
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
/** A request title must be a standalone line of this many characters. */
export const REQUEST_TITLE_MIN = 12;
export const REQUEST_TITLE_MAX = 120;
/** An inbox row still unfiled after this gets one nudge to its manager. */
export const REQUEST_NUDGE_MS = 10 * 60_000;
/** Filed inbox rows older than this are pruned. */
export const INBOX_KEEP_MS = 30 * 24 * 60 * 60_000;
/** Longest owner message kept in the inbox. */
export const INBOX_TEXT_MAX = 2000;
/** The docs index reads at most this many files per project, each up to DOC_BYTES_MAX. */
export const DOC_FILES_MAX = 200;
export const DOC_BYTES_MAX = 256 * 1024;
/** The docs index runs on every this-many-th tick. */
export const DOC_INDEX_EVERY = 3;

/** `T-<id>`, the id people see. */
export const taskRef = (id: number): string => `T-${id}`;
/** The id in `T-42` (case-insensitive), or null. */
export function parseTaskRef(ref: string): number | null {
  const m = /^T-(\d+)$/i.exec(ref.trim());
  return m ? Number(m[1]) : null;
}
/** Zero counts for every status. */
export const emptyCounts = (): TaskCounts => ({ backlog: 0, todo: 0, in_progress: 0, review: 0, done: 0, blocked: 0, cancelled: 0 });
