import type { BudgetState } from "../../host/host.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { OtherRow } from "./managers.attention.ts";
import { terminalManagers } from "./managers.attention.ts";
import { byCreated, projectLabel } from "./managers.list.ts";
import type { RowSummary } from "./managers.live.ts";
import { managerStatus, workersLine, type RowStatus } from "./managers.status.ts";

// One list for every manager (managers v3): host-owned ones and those running in a terminal, split into "Running now"
// and "Saved (not running)". Pure: `now` and the live data are passed in.

export type Source = "dashboard" | "terminal";
const SAY = words(
  {
    chat: "Dashboard chat", terminal: "Terminal", working: "Working", idle: "Idle", attention: "Needs you",
    activity: "Activity in the last 2 minutes", needsYou: "Needs you", answerThere: "Waiting for an answer in its terminal",
    forHelpers: (n: number) => `Waiting for ${n} helper${n === 1 ? "" : "s"}`, quiet: "No activity in the last 2 minutes",
  },
  {
    chat: "Chat dasbor", terminal: "Terminal", working: "Bekerja", idle: "Menganggur", attention: "Menunggu Anda",
    activity: "Ada kegiatan dalam 2 menit terakhir", needsYou: "Menunggu Anda", answerThere: "Menunggu jawaban di terminalnya",
    forHelpers: (n) => `Menunggu ${fmtInt(n)} pembantu`, quiet: "Tidak ada kegiatan dalam 2 menit terakhir",
  },
);
export const SOURCE_LABEL: Readonly<Record<Source, string>> = { get dashboard() { return SAY().chat; }, get terminal() { return SAY().terminal; } };
/** Status groups the filter offers. */
export type StatusGroup = "working" | "attention" | "idle";
export const GROUP_LABEL: Readonly<Record<StatusGroup, string>> = { get working() { return SAY().working; }, get attention() { return SAY().attention; }, get idle() { return SAY().idle; } };

export interface UnifiedRow {
  /** Manager id (dashboard) or session id (terminal). */
  key: string;
  source: Source;
  name: string;
  path: string;
  cwd: string | null;
  /** Division name; "Default" for the built-in `manager`; null for another agent. */
  division: string | null;
  agent: string;
  status: RowStatus;
  group: StatusGroup;
  /** Running workers; undefined while unknown. */
  workers: number | undefined;
  workersText: string;
  costUsd: number | undefined;
  lastActivity: string | null;
  running: boolean;
  href: string;
  m?: ManagerRow;
  o?: OtherRow;
}

export interface UnifiedInput {
  managers: readonly ManagerRow[];
  others: readonly OtherRow[];
  now: number;
  home: string | null;
  summaries?: Record<string, RowSummary>;
  spent?: BudgetState["perManager"];
}

const DEFAULT_AGENT = "manager";
const OFF: readonly ManagerRow["status"][] = ["suspended", "exited"];
const ATTENTION: readonly RowStatus["key"][] = ["needs_you", "stuck", "crashed", "crash-loop", "folder-missing", "paused"];

const groupOf = (s: RowStatus): StatusGroup => (s.key === "working" || s.key === "starting" ? "working" : ATTENTION.includes(s.key) ? "attention" : "idle");
const divisionOf = (agent: string, name: string | undefined): string | null => name ?? (agent === DEFAULT_AGENT ? "Default" : null);

/** Status of a terminal session, in the same vocabulary as a host row. */
export function terminalRowStatus(o: Pick<OtherRow, "status" | "workers">): RowStatus {
  const t = SAY();
  if (o.status === "busy") return { key: "working", label: t.working, tone: "info", reason: t.activity };
  if (o.status === "waiting") return { key: "needs_you", label: t.needsYou, tone: "warning", reason: t.answerThere };
  return o.workers > 0
    ? { key: "idle", label: t.forHelpers(o.workers), tone: "info" }
    : { key: "idle", label: t.idle, tone: "success", reason: t.quiet };
}

function hostRow(m: ManagerRow, x: UnifiedInput): UnifiedRow {
  const running = !OFF.includes(m.status);
  const s = x.summaries?.[m.id];
  const workers = running ? Math.max(s?.workers ?? 0, m.workers ?? 0) : 0;
  const status = managerStatus(m, x.now, workers);
  const p = projectLabel(m.cwd, x.home);
  const known = s !== undefined || m.workers !== undefined;
  return {
    key: m.id, source: "dashboard", name: m.name ?? p.name, path: p.path, cwd: m.cwd, division: divisionOf(m.agent, m.division), agent: m.agent,
    status, group: groupOf(status), workers: known ? workers : undefined, workersText: workersLine(known ? workers : undefined, m.stalledWorkers),
    costUsd: x.spent?.[m.id]?.spentTodayUsd, lastActivity: m.lastEventAt ?? m.createdAt, running, href: `/managers/${encodeURIComponent(m.id)}`, m,
  };
}

function terminalRow(o: OtherRow, x: UnifiedInput): UnifiedRow {
  const p = o.cwd ? projectLabel(o.cwd, x.home) : { name: o.title ?? o.sessionId.slice(0, 8), path: "" };
  const agent = o.mainAgent ?? DEFAULT_AGENT;
  const status = terminalRowStatus(o);
  return {
    key: o.sessionId, source: "terminal", name: p.name, path: p.path, cwd: o.cwd, division: divisionOf(agent, o.division), agent,
    status, group: groupOf(status), workers: o.workers, workersText: workersLine(o.workers, o.stalledWorkers), costUsd: o.todayUsd,
    lastActivity: o.lastTs, running: true, href: `/sessions/${encodeURIComponent(o.sessionId)}`, o,
  };
}

/** Host rows in their stable order (pinned, then newest created); terminal rows after them by project, then session id. */
function stable(a: UnifiedRow, b: UnifiedRow): number {
  if (a.m && b.m) return byCreated(a.m, b.m);
  if (a.m || b.m) return a.m ? -1 : 1;
  return a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
}

/**
 * Running managers and saved host managers that don't run, each in a stable order: a status or activity change never moves
 * a row (it shows in the status badge), only starting or stopping one does.
 */
export function unifiedRows(x: UnifiedInput): { running: UnifiedRow[]; saved: UnifiedRow[] } {
  const host = x.managers.map((m) => hostRow(m, x));
  const term = terminalManagers(x.others, x.managers).map((o) => terminalRow(o, x));
  return { running: [...host.filter((r) => r.running), ...term].sort(stable), saved: host.filter((r) => !r.running).sort(stable) };
}

export interface Filters { q: string; status: StatusGroup[]; source: Source[]; division: string[]; project: string[] }
export const NO_FILTERS: Filters = { q: "", status: [], source: [], division: [], project: [] };
export const isFiltered = (f: Filters) => f.q.trim() !== "" || f.status.length + f.source.length + f.division.length + f.project.length > 0;

const inFacet = <T,>(picked: readonly T[], v: T) => picked.length === 0 || picked.includes(v);

/** Rows matching every filter (an empty facet matches all); the search looks at project, path, division and agent. */
export function filterRows(rows: readonly UnifiedRow[], f: Filters): UnifiedRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) =>
    inFacet(f.status, r.group) && inFacet(f.source, r.source) && inFacet(f.division, r.division ?? "") && inFacet(f.project, r.name) &&
    (!q || [r.name, r.path, r.division ?? "", r.agent].some((t) => t.toLowerCase().includes(q))));
}

/** Distinct values for a filter menu, sorted. */
export const optionsOf = (rows: readonly UnifiedRow[], pick: (r: UnifiedRow) => string | null): string[] =>
  [...new Set(rows.map(pick).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b));

/** Today's spend of the running list (unknown costs count as 0). */
export const costToday = (rows: readonly UnifiedRow[]): number => rows.reduce((n, r) => n + (r.costUsd ?? 0), 0);

/** `cd <cwd> && claude --resume <id>`: continue a terminal session elsewhere once its terminal is closed. */
export const resumeCommand = (sessionId: string, cwd: string | null): string =>
  `${cwd ? `cd ${JSON.stringify(cwd)} && ` : ""}claude --resume ${sessionId}`;
