import type { ProjectRow, ProjectsPeriod } from "../../server/dashboard.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { fmtDelta } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { projectTotals } from "@/lib/projects.table.ts";
import { sessionStatus } from "@/lib/status.level.ts";

/** Sort choices of the toolbar: URL sort key, label and the direction it sorts in. */
export const SORT_CHOICES = [
  { id: "last", label: "Recent", dir: "desc" },
  { id: "cost", label: "Cost", dir: "desc" },
  { id: "name", label: "Name", dir: "asc" },
  { id: "sessions", label: "Sessions", dir: "desc" },
] as const;

/** One card of the grid: a project plus the worktrees of its repo folded under it. */
export interface ProjectCardModel { row: ProjectRow; worktrees: ProjectRow[] }

/** Folds each worktree under the listed project whose display path is its repo; a worktree whose repo is not listed keeps its own card. Order is kept. */
export function foldWorktrees(rows: readonly ProjectRow[]): ProjectCardModel[] {
  const byPath = new Map<string, ProjectCardModel>();
  for (const r of rows) if (r.kind !== "worktree") byPath.set(r.path_display, { row: r, worktrees: [] });
  const out: ProjectCardModel[] = [];
  for (const r of rows) {
    const parent = r.kind === "worktree" && r.repo ? byPath.get(r.repo) : undefined;
    if (parent) parent.worktrees.push(r);
    else out.push(r.kind === "worktree" ? { row: r, worktrees: [] } : byPath.get(r.path_display)!);
  }
  return out;
}

/** Element-wise sum of equal-length series (shorter ones count as 0 past their end). */
export function sumSeries(series: readonly (readonly number[])[]): number[] {
  const len = Math.max(0, ...series.map((s) => s.length));
  return Array.from({ length: len }, (_, i) => series.reduce((a, s) => a + (s[i] ?? 0), 0));
}

/** What the header strip shows. `delta` = % change vs the previous window (null = no baseline); `isNew` = nothing was spent before. */
export interface ProjectsSummary { live: number; cost: number; prev: number | null; delta: number | null; isNew: boolean; top: ProjectRow | null; topShare: number; cache: number; spark: number[] }

/** Header strip numbers over the listed projects; spend and its delta come from the server's whole-window `period`. */
export function projectsSummary(rows: readonly ProjectRow[], period: ProjectsPeriod, now: number): ProjectsSummary {
  const top = rows.reduce<ProjectRow | null>((a, r) => (!a || r.cost_usd > a.cost_usd ? r : a), null);
  const listed = rows.reduce((a, r) => a + r.cost_usd, 0);
  return {
    live: rows.filter((r) => sessionStatus(r.last_ts, now) === "live").length,
    cost: period.cost_usd,
    prev: period.prev_cost_usd,
    delta: fmtDelta(period.cost_usd, period.prev_cost_usd),
    isNew: period.prev_cost_usd === 0 && period.cost_usd > 0,
    top: top && top.cost_usd > 0 ? top : null,
    topShare: top && listed > 0 ? top.cost_usd / listed : 0,
    cache: projectTotals([...rows]).cache,
    spark: sumSeries(rows.map((r) => r.spark)),
  };
}

/** Managers still running (any status but exited), by the project path they run in. */
export function managersByProject(managers: readonly ManagerRow[]): Map<string, ManagerRow[]> {
  const out = new Map<string, ManagerRow[]>();
  for (const m of managers) if (m.status !== "exited") out.set(m.cwd, [...(out.get(m.cwd) ?? []), m]);
  return out;
}

/** Faces for a project: its running managers first, then the agents that worked there, without repeats, at most `max`. */
export function facesOf(row: Pick<ProjectRow, "agents">, managers: readonly ManagerRow[] = [], max = 4): { name: string; manager: boolean }[] {
  const seen = new Set<string>();
  const out: { name: string; manager: boolean }[] = [];
  for (const f of [...managers.map((m) => ({ name: m.agent, manager: true })), ...row.agents.map((name) => ({ name, manager: false }))]) {
    if (seen.has(f.name) || out.length >= max) continue;
    seen.add(f.name);
    out.push(f);
  }
  return out;
}

/** Links a project offers. `chat` opens its running manager's chat, else starts one with the manager agent; `memoryKey` = its brain key, when it has notes. */
export function projectLinks(project: string, managers: readonly ManagerRow[] = [], range?: string, memoryKey?: string) {
  const live = managers[0];
  return {
    workspace: hashHref("/workspace", { root: project }),
    chat: hashHref("/workspace", live ? { root: project, chat: live.id } : { root: project, agent: "manager" }),
    sessions: hashHref("/sessions", { project, range }),
    memory: hashHref(memoryKey ? `/memory/${encodeURIComponent(memoryKey)}` : "/memory"),
  };
}
