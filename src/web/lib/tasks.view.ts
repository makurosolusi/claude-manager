// Pure helpers of the Workspace Tasks tab: URL <-> filters, columns, tones, the remote merge and formatting. No React, no fetch.
import { nameUrl } from "../../nodes/remotes.label.ts";
import { PRIORITY_LABELS, REVIEW_STALE_MS, TASK_STATUSES, taskRef, type Task, type TaskCounts, type TaskDigest, type TaskListItem, type TaskPriority, type TaskStatus } from "../../tasks/tasks.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtTokens } from "./format.ts";

export type TasksMode = "board" | "list";

/** What the toolbar holds; all of it lives in the URL so a link reproduces the view. */
export interface TaskFilters {
  mode: TasksMode;
  /** True: only the open project's tasks; false: every project. */
  thisProject: boolean;
  /** True: this machine plus the open tasks of the remote machines. */
  allMachines: boolean;
  manager: string;
  agent: string;
  statuses: TaskStatus[];
  q: string;
}

export const STATUS_LABEL: Readonly<Record<TaskStatus, string>> = { backlog: "Backlog", todo: "To do", in_progress: "In progress", review: "Review", done: "Done", blocked: "Blocked", cancelled: "Cancelled" };
export const STATUS_TONE: Readonly<Record<TaskStatus, ToneKey>> = { backlog: "neutral", todo: "info", in_progress: "info", review: "warning", done: "success", blocked: "danger", cancelled: "neutral" };
/** Board columns in order; Cancelled is a collapsed strip under them. */
export const BOARD_COLUMNS: readonly TaskStatus[] = ["backlog", "todo", "in_progress", "review", "blocked", "done"];
/** The Done column shows this many cards. */
export const DONE_SHOWN = 50;
/** The board reads one big page: the columns need the whole picture, the list pages with Load more. */
export const BOARD_LIMIT = 200;

/**
 * A poll's fresh first page merged into the rows on screen: page 1 is replaced, the rows "Load more" added past it are kept
 * (a row now on page 1 is not repeated). The rows stay until the filters change.
 */
export function mergeFirstPage(prev: readonly TaskListItem[], first: readonly TaskListItem[], limit: number): TaskListItem[] {
  const ids = new Set(first.map((t) => t.id));
  return [...first, ...prev.slice(limit).filter((t) => !ids.has(t.id))];
}

/** "Showing 200 of 340" when the board holds fewer tasks than the filters match (the counts ignore the status filter); else null. */
export function showingNote(shown: number, counts: TaskCounts | undefined, statuses: readonly TaskStatus[]): string | null {
  if (!counts) return null;
  const total = (statuses.length ? statuses : TASK_STATUSES).reduce((n, s) => n + counts[s], 0);
  return total > shown ? `Showing ${shown} of ${total} tasks. Narrow the filters or use the list to see the rest.` : null;
}
/** The Tasks summary line: "3 tasks · 1 blocked · review T-1" (cancelled tasks do not count; the review part names the first task waiting for a look). */
export function tasksSummary(items: readonly Pick<Task, "id" | "status">[], counts: TaskCounts | undefined): string {
  const of = (s: TaskStatus) => counts?.[s] ?? items.filter((i) => i.status === s).length;
  const total = TASK_STATUSES.filter((s) => s !== "cancelled").reduce((n, s) => n + of(s), 0);
  const review = items.find((i) => i.status === "review");
  return [`${total} ${total === 1 ? "task" : "tasks"}`, of("blocked") > 0 && `${of("blocked")} blocked`, review && `review ${taskRef(review.id)}`].filter(Boolean).join(" · ");
}
export const PRIORITY_TONE: Readonly<Record<TaskPriority, ToneKey>> = { 0: "danger", 1: "warning", 2: "neutral", 3: "neutral" };

export const DEFAULT_FILTERS: TaskFilters = { mode: "board", thisProject: true, allMachines: false, manager: "", agent: "", statuses: [], q: "" };

const isStatus = (s: string): s is TaskStatus => (TASK_STATUSES as readonly string[]).includes(s);

/** Filters from the page's `?view=tasks&…` params. */
export function filtersOf(p: URLSearchParams): TaskFilters {
  return {
    mode: p.get("mode") === "list" ? "list" : "board",
    thisProject: p.get("scope") !== "all",
    allMachines: p.get("machines") === "all",
    manager: p.get("manager") ?? "",
    agent: p.get("agent") ?? "",
    statuses: (p.get("status") ?? "").split(",").filter(isStatus),
    q: p.get("q") ?? "",
  };
}

/** The params that carry `f` (defaults are left out), for `workspaceHref(..., extra)`. `task` keeps the open drawer. */
export function paramsOf(f: TaskFilters, task?: string | null): Record<string, string> {
  const out: Record<string, string> = { view: "tasks" };
  if (f.mode === "list") out.mode = "list";
  if (!f.thisProject) out.scope = "all";
  if (f.allMachines) out.machines = "all";
  if (f.manager) out.manager = f.manager;
  if (f.agent) out.agent = f.agent;
  if (f.statuses.length) out.status = f.statuses.join(",");
  if (f.q) out.q = f.q;
  if (task) out.task = task;
  return out;
}

/** The query of GET /api/tasks for `f`; `project` is the open project's id (the API filters on it). */
export function queryOf(f: TaskFilters, project: string | undefined, limit: number, cursor?: string): Record<string, string | number | undefined> {
  return { project: f.thisProject ? project : undefined, manager: f.manager, agent: f.agent, status: f.statuses.join(","), q: f.q.trim(), limit, cursor };
}

/** Stable key of a filter set, for effects. */
export const filterKey = (f: TaskFilters, project: string | undefined): string => JSON.stringify([queryOf(f, project, 0), f.allMachines]);

/** Review for more than 24 h: the merge was probably never seen (squash merges are not detected). */
export const mergeNotDetected = (t: Pick<Task, "status" | "updatedAt">, now: number): boolean => t.status === "review" && now - t.updatedAt > REVIEW_STALE_MS;

export const priorityLabel = (p: TaskPriority): string => PRIORITY_LABELS[p];

/** "45m", "2h 5m", "—". */
export function fmtMin(min: number | null | undefined): string {
  if (min == null) return "—";
  if (min < 60) return `${min}m`;
  return min % 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min / 60}h`;
}
export const tokensText = (n: number | null | undefined): string => (n == null ? "—" : fmtTokens(n));

/** Actual against estimated minutes: "12m of 30m" or "12m". */
export const minVsEst = (actual: number | null, est: number | null): string => (est == null ? fmtMin(actual) : `${fmtMin(actual)} of ${fmtMin(est)}`);

/** One open task of a remote machine, tagged with where it lives. Read-only: it opens on that machine's dashboard. */
export interface RemoteRow { machine: string; href: string | null; task: TaskDigest["open"][number] }

/** A remote machine as the merge needs it: its name, tunnel and digest. */
export interface RemoteSource { name: string; alias: string; label: string | null; port: number | null; tunnelOn: boolean; digest: TaskDigest | null | undefined }

/** `http://<label>.localhost:<port>/#/workspace?view=tasks&task=<id>`; null without a live named tunnel. */
export function remoteHref(label: string | null, port: number | null, tunnelOn: boolean, id: number): string | null {
  return label && port && tunnelOn ? `${nameUrl(label, port)}#/workspace?view=tasks&task=${id}` : null;
}

/** Open tasks of the remotes that pass the filters (status, manager, agent and text; project ids differ per machine, so no project filter). */
export function remoteRows(sources: readonly RemoteSource[], f: TaskFilters): RemoteRow[] {
  const q = f.q.trim().toLowerCase();
  const rows: RemoteRow[] = [];
  for (const s of sources) {
    for (const task of s.digest?.open ?? []) {
      if (f.statuses.length && !f.statuses.includes(task.status)) continue;
      if (f.manager && task.managerId !== f.manager) continue;
      if (f.agent && task.assigneeName !== f.agent) continue;
      if (q && !`${task.title} ${taskRef(task.id)}`.toLowerCase().includes(q)) continue;
      rows.push({ machine: s.alias || s.name, href: remoteHref(s.label, s.port, s.tunnelOn, task.id), task });
    }
  }
  return rows.sort((a, b) => b.task.updatedAt - a.task.updatedAt);
}

/** Distinct non-empty values, sorted: the filter pickers' options. */
export const distinct = (values: readonly (string | null | undefined)[]): string[] => [...new Set(values.filter((v): v is string => !!v))].sort();

/** Who a history row names: `host`, `brain`, `manager:ab12cd34`, `owner:loopback`. */
export function byLabel(by: string): string {
  if (by.startsWith("owner")) return "You";
  if (by.startsWith("manager")) return "Manager";
  return by === "brain" ? "Brain" : "Host";
}
