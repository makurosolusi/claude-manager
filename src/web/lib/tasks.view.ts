// Pure helpers of the Workspace Tasks tab: URL <-> filters, columns, tones, the remote merge and formatting. No React, no fetch.
import { nameUrl } from "../../nodes/remotes.label.ts";
import { PRIORITY_LABELS, REVIEW_STALE_MS, TASK_STATUSES, type Task, type TaskDigest, type TaskListItem, type TaskPriority, type TaskStatus } from "../../tasks/tasks.types.ts";
import { matchesSearch, searchWords } from "../../tasks/search.match.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt, fmtTokens } from "./format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    priority: PRIORITY_LABELS as Readonly<Record<TaskPriority, string>>,
    mins: (m: number) => `${m}m`, hours: (h: number) => `${h}h`, hoursMins: (h: number, m: number) => `${h}h ${m}m`, of: (a: string, b: string) => `${a} of ${b}`,
    you: "You", manager: "Manager", brain: "Brain", host: "Host",
  },
  {
    priority: { 0: "mendesak", 1: "tinggi", 2: "normal", 3: "rendah" },
    mins: (m) => `${fmtInt(m)} mnt`, hours: (h) => `${fmtInt(h)} jam`, hoursMins: (h, m) => `${fmtInt(h)} jam ${fmtInt(m)} mnt`, of: (a, b) => `${a} dari ${b}`,
    you: "Anda", manager: "Manager", brain: "Otak proyek", host: "Host",
  },
);

/** `timeline` shows all top-level tasks over time, so it exists on the tab All only. */
export type TasksMode = "board" | "list" | "timeline";
/** The view tabs: what needs the owner, open work, all work, or the research/plan documents. */
export type TasksTab = "needs" | "active" | "all" | "docs";
export const TASKS_TABS: readonly TasksTab[] = ["needs", "active", "all", "docs"];
/** The tabs' names, in the page's language. */
export const TAB_LABEL = words<Record<TasksTab, string>>(
  { needs: "Needs you", active: "Active", all: "All", docs: "Docs" },
  { needs: "Menunggu Anda", active: "Aktif", all: "Semua", docs: "Dokumen" },
);
/** The statuses the Active tab reads when no status filter is set. */
export const ACTIVE_STATUSES: readonly TaskStatus[] = ["todo", "in_progress", "review", "blocked"];

/** What the toolbar holds; all of it lives in the URL so a link reproduces the view. */
export interface TaskFilters {
  tab: TasksTab;
  mode: TasksMode;
  /** True: only the open project's tasks; false: every project. */
  thisProject: boolean;
  /** The all-projects page: leave out hidden projects. Set by the view, never read from the URL. */
  visibleOnly?: boolean;
  /** True: this machine plus the open tasks of the remote machines. */
  allMachines: boolean;
  manager: string;
  agent: string;
  statuses: TaskStatus[];
  q: string;
}

/** The statuses' names, in the page's language; the stored value stays English. */
export const STATUS_LABEL = words<Record<TaskStatus, string>>(
  { backlog: "Backlog", todo: "To do", in_progress: "In progress", review: "Review", done: "Done", blocked: "Blocked", cancelled: "Cancelled" },
  { backlog: "Backlog", todo: "Akan dikerjakan", in_progress: "Sedang dikerjakan", review: "Perlu dicek", done: "Selesai", blocked: "Macet (diblokir)", cancelled: "Dibatalkan" },
);
export const STATUS_TONE: Readonly<Record<TaskStatus, ToneKey>> = { backlog: "neutral", todo: "info", in_progress: "info", review: "warning", done: "success", blocked: "danger", cancelled: "neutral" };
/** Board columns in order; Cancelled is a collapsed strip under them. */
export const BOARD_COLUMNS: readonly TaskStatus[] = ["backlog", "todo", "in_progress", "review", "blocked", "done"];

/**
 * A poll's fresh first page merged into the rows on screen: page 1 is replaced, the rows "Load more" added past it are kept
 * (a row now on page 1 is not repeated). The rows stay until the filters change.
 */
export function mergeFirstPage(prev: readonly TaskListItem[], first: readonly TaskListItem[], limit: number): TaskListItem[] {
  const ids = new Set(first.map((t) => t.id));
  return [...first, ...prev.slice(limit).filter((t) => !ids.has(t.id))];
}

export const PRIORITY_TONE: Readonly<Record<TaskPriority, ToneKey>> = { 0: "danger", 1: "warning", 2: "neutral", 3: "neutral" };

export const DEFAULT_FILTERS: TaskFilters = { tab: "all", mode: "board", thisProject: true, allMachines: false, manager: "", agent: "", statuses: [], q: "" };

const isStatus = (s: string): s is TaskStatus => (TASK_STATUSES as readonly string[]).includes(s);

/** Filters from the page's `?view=tasks&…` params. */
export function filtersOf(p: URLSearchParams): TaskFilters {
  const tab = p.get("tab") as TasksTab | null;
  const known = tab && TASKS_TABS.includes(tab) ? tab : DEFAULT_FILTERS.tab;
  const mode = p.get("mode");
  return {
    tab: known,
    mode: mode === "list" || (mode === "timeline" && known === "all") ? mode : "board",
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
  if (f.tab !== DEFAULT_FILTERS.tab) out.tab = f.tab;
  if (f.mode === "list" || (f.mode === "timeline" && f.tab === "all")) out.mode = f.mode;
  if (!f.thisProject) out.scope = "all";
  if (f.allMachines) out.machines = "all";
  if (f.manager) out.manager = f.manager;
  if (f.agent) out.agent = f.agent;
  if (f.statuses.length) out.status = f.statuses.join(",");
  if (f.q) out.q = f.q;
  if (task) out.task = task;
  return out;
}

/** The query of GET /api/tasks for `f` (the Docs tab reads only research/plan documents, every other tab none of them); `project` is the open project's id (the API filters on it). */
export function queryOf(f: TaskFilters, project: string | undefined, limit: number, cursor?: string): Record<string, string | number | undefined> {
  return { project: f.thisProject ? project : undefined, visible: f.visibleOnly ? 1 : undefined, manager: f.manager, agent: f.agent, status: f.statuses.join(","), q: f.q.trim(), docs: f.tab === "docs" ? "only" : "hide", limit, cursor };
}

/** The filters the host is asked with: the Active tab reads only the open statuses unless a status filter is set. */
export const readFilters = (f: TaskFilters): TaskFilters =>
  (f.tab === "active" && f.statuses.length === 0 ? { ...f, statuses: [...ACTIVE_STATUSES] } : f);

/** The board columns of a tab: Active shows only the open ones. */
export const tabColumns = (tab: TasksTab): readonly TaskStatus[] => (tab === "active" ? ACTIVE_STATUSES : BOARD_COLUMNS);


/** Stable key of a filter set, for effects. */
export const filterKey = (f: TaskFilters, project: string | undefined): string => JSON.stringify([queryOf(f, project, 0), f.allMachines]);

/** Review for more than 24 h: the merge was probably never seen (squash merges are not detected). */
export const mergeNotDetected = (t: Pick<Task, "status" | "updatedAt">, now: number): boolean => t.status === "review" && now - t.updatedAt > REVIEW_STALE_MS;

export const priorityLabel = (p: TaskPriority): string => SAY().priority[p];

/** "45m", "2h 5m", "—". */
export function fmtMin(min: number | null | undefined): string {
  if (min == null) return "—";
  const t = SAY();
  if (min < 60) return t.mins(min);
  return min % 60 ? t.hoursMins(Math.floor(min / 60), min % 60) : t.hours(min / 60);
}
export const tokensText = (n: number | null | undefined): string => (n == null ? "—" : fmtTokens(n));

/** Actual against estimated minutes: "12m of 30m" or "12m". */
export const minVsEst = (actual: number | null, est: number | null): string => (est == null ? fmtMin(actual) : SAY().of(fmtMin(actual), fmtMin(est)));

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
  const find = searchWords(f.q);
  const rows: RemoteRow[] = [];
  for (const s of sources) {
    for (const task of s.digest?.open ?? []) {
      if (f.statuses.length && !f.statuses.includes(task.status)) continue;
      if (f.manager && task.managerId !== f.manager) continue;
      if (f.agent && task.assigneeName !== f.agent) continue;
      if (!matchesSearch(find, task.id, task.title)) continue;
      rows.push({ machine: s.alias || s.name, href: remoteHref(s.label, s.port, s.tunnelOn, task.id), task });
    }
  }
  return rows.sort((a, b) => b.task.updatedAt - a.task.updatedAt);
}

/** Distinct non-empty values, sorted: the filter pickers' options. */
export const distinct = (values: readonly (string | null | undefined)[]): string[] => [...new Set(values.filter((v): v is string => !!v))].sort();

/** Who a history row names: `host`, `brain`, `manager:ab12cd34`, `owner:loopback`. */
export function byLabel(by: string): string {
  const t = SAY();
  if (by.startsWith("owner")) return t.you;
  if (by.startsWith("manager")) return t.manager;
  return by === "brain" ? t.brain : t.host;
}
