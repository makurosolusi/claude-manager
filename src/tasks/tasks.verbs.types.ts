import type { Proof, ProofShareArgs } from "../proofs/proofs.types.ts";
import type { DecisionAct, RequestDecision, RequestDetail, RequestsPage } from "./requests.types.ts";
import type { HangCounts, HangRow } from "./tasks.hanging.ts";
import type { InboxChannel, InboxItem, InboxState, Task, TaskAnalytics, TaskDetail, TaskDigest, TaskHistory, TaskPage, TaskPriority, TaskStatus } from "./tasks.types.ts";
import type { HostSample } from "./tasks.usual.ts";
import type { WishAnswer } from "./tasks.wishes.ts";
import type { TimelineFilter, TimelineKind, TimelinePage, TimelineProject } from "./timeline.types.ts";

/** Rows of `tasks.hanging` without a `limit`, and the most one call returns. */
export const HANGING_LIMIT = 50;
export const HANGING_LIMIT_MAX = 200;

/** Filters and keyset cursor of `tasks.list`; `agent` matches the assignee name or role, `q` is a search (search.match.ts). */
export interface TasksListArgs {
  project?: string;
  managerId?: string;
  agent?: string;
  status?: TaskStatus[];
  q?: string;
  /** `only`: research and plan documents; `hide`: everything else. Absent: both. */
  docs?: "only" | "hide";
  /** `hide`: leaves out the owner's requests themselves, and each row says where it comes from. */
  requests?: "hide";
  /** 1-200, default 50. */
  limit?: number;
  /** `"<updatedAt>:<id>"` from the previous page's `next`. */
  cursor?: string;
  /** Leaves out hidden projects (the all-projects page). */
  visible?: true;
}

/** The task filed from one owner message, with the commits of its runs. */
export interface MessageTask { uuid: string; taskId: number; status: TaskStatus; commits: string[] }

/** The reads of "Your requests", served by the board (board.host.ts), which holds each chat's live state. `HostVerbs` extends this. */
export interface RequestsVerbs {
  /** Every request the owner gave in the project (a DB key), or with `all` in every project not hidden, in whole days of `tz`; `before` is the previous page's `next`; `q` keeps what matches a search (search.match.ts). */
  "tasks.requests": { args: { project?: string; all?: true; tz: string; before?: string; q?: string }; result: RequestsPage };
  /** One project's requests or tasks with their whole life, of the rows that lived in `from`..`to`; `cursor` is the previous page's `next`; `q` keeps what matches a search (search.match.ts). */
  "tasks.timeline": { args: { project: string; kind: TimelineKind; from: number; to: number; cursor?: string; state?: TimelineFilter; q?: string }; result: TimelinePage };
  /** One summary line per project not hidden. */
  "tasks.timeline.projects": { args: { kind: TimelineKind; from: number; to: number }; result: { projects: TimelineProject[] } };
  /** One owner request's journey and messages; 404 for any other task. */
  "tasks.request": { args: { id: number }; result: RequestDetail };
}

/**
 * The task system's host verbs. `HostVerbs` extends this. Errors: 400 bad args (title ≤200, body ≤4000, comment ≤2000 after
 * control characters are stripped), 404 unknown task or manager. `by` = `owner:<deviceId|loopback>`.
 */
export interface TasksVerbs {
  "tasks.list": { args: TasksListArgs; result: TaskPage };
  /** Every open row but documents and notes, with whose turn it is (tasks.hanging.ts); `more` = rows past `limit`, `counts` covers all. Read-only. */
  "tasks.hanging": { args: { managerId?: string; project?: string; limit?: number }; result: { rows: HangRow[]; counts: HangCounts; more: number } };
  /** A manager shares proof of a task of its own project (proofs.host.ts). */
  "tasks.proof.add": { args: ProofShareArgs; result: Proof };
  "tasks.get": { args: { id: number; historyBefore?: number }; result: TaskDetail };
  "tasks.create": { args: { cwd: string; /** Absent: the task stays unassigned in todo and no manager is told. */ managerId?: string; title: string; body?: string; priority?: TaskPriority; parentId?: number; by: string }; result: { task: Task } };
  "tasks.priority": { args: { id: number; priority: TaskPriority; by: string }; result: { task: Task } };
  /** The owner moves a task to any status (board drag or Alt+←/→); `from` is the status the board showed, 409 when it moved since. */
  "tasks.status": { args: { id: number; status: TaskStatus; from: TaskStatus; by: string; /** His Undo of his last move: reason and time come back too. */ undo?: true }; result: { task: Task } };
  /**
   * The owner gives an open task to a manager of its project, or with `managerId` null takes it back. `from` is the manager the
   * page showed (409 when it changed). `was` in the reply: the give also moved the task out of backlog; Undo sends it as `back`.
   */
  "tasks.assign": { args: { id: number; managerId: string | null; from: string | null; by: string; back?: "backlog" }; result: { task: Task; was?: { status: "backlog" } } };
  "tasks.comment": { args: { id: number; text: string; by: string }; result: { history: TaskHistory } };
  /** `since` in epoch ms. */
  "tasks.analytics": { args: { since: number; project?: string; visible?: true }; result: TaskAnalytics };
  "tasks.digest": { args: Record<string, never>; result: TaskDigest };
  /** An owner message becomes an inbox row, unless it is a question, an acknowledgement or a slash command, or its `uuid` is known. */
  "tasks.capture": { args: { managerId: string; uuid: string; text: string; channel: InboxChannel; question?: boolean }; result: { captured: boolean; id?: number } };
  "tasks.inbox": { args: { managerId?: string; project?: string; limit?: number; visible?: true }; result: { items: InboxItem[] } };
  /** The tasks filed from these owner messages (at most 200 uuids); a message not filed yet is absent. Read-only. */
  "tasks.byMessage": { args: { uuids: string[] }; result: { items: MessageTask[] } };
  /** What the finished requests of a project took, for the range of their kind; `costRefs` stay between host and server. Read-only. */
  "tasks.usual": { args: { project: string }; result: { samples: HostSample[] } };
  /** Files inbox rows. 409 `conflict` (the message names the T-n) when a new task repeats an open one and `force` is not set. */
  "tasks.file": { args: { ids: number[]; action: "task" | "merge" | "question" | "drop"; title?: string; label?: string; body?: string; into?: number; priority?: TaskPriority; force?: boolean; /** For task and merge: each thing he asked for (tasks.wishes.ts). */ wishes?: string[]; /** For question: the answer in one line; a manager must give it. */ answer?: string; /** For merge: he says finished work still fails; a manager must say after ended work. */ stillWrong?: boolean; /** For task and merge: the minutes of the whole request (tasks.size.ts); an older tool gives none. */ minutes?: number; by: string }; result: { state: InboxState; task: Task | null; label?: string; kept?: true; /** After a merge: the request whose next coder his words now hold. */ circles?: number } };
  /** A new title (and short name) for an owner request; the old one stays in its history (tasks.inbox.ts `renameRequest`). */
  "tasks.rename": { args: { id: number; title: string; label?: string; by: string }; result: { task: Task } };
  /** Creates docs/research/<slug>.md or docs/plans/<slug>.md from its template; 409 when it exists. */
  "tasks.doc.new": { args: { cwd: string; kind: "research" | "plan"; title: string }; result: { path: string; task: Task } };
  /** Creates the plan file of a research card and marks the research promoted. */
  "tasks.doc.promote": { args: { id: number }; result: { task: Task } };
  "tasks.doc.close": { args: { id: number; reason: string }; result: { task: Task } };
  /**
   * A manager closes open tasks of its own project (tasks.close.ts); all or nothing, 409 naming each task it refused.
   * `unpictured`: requests closed as done that changed a screen and keep no picture, each named once.
   */
  "tasks.close": { args: { managerId: string; ids: number[]; as: "done" | "cancelled"; reason: string; evidence?: string; result?: string; /** Answers to the wishes of the one request closed here. */ wishes?: WishAnswer[] }; result: { tasks: Task[]; unpictured?: number[] } };
  /**
   * A decision about one owner request (tasks.decide.ts). `from` is the status the caller saw: 409 when it moved since. `until`
   * (epoch ms) only with `later`. `by` = `owner:<…>` or `manager:<id>`; a manager needs `why` and cannot override the owner.
   * `decision` is null after undo; `finishing` counts helpers still running on it.
   */
  "tasks.decide": { args: { id: number; act: DecisionAct | "undo"; from: TaskStatus; until?: number; why?: string; by: string }; result: { task: Task; decision: RequestDecision | null; finishing: number } };
}
