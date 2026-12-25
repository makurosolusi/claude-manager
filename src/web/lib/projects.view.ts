import type { ProjectInsight, ProjectRow } from "../../server/dashboard.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { fmtDelta } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { projectTotals } from "@/lib/projects.table.ts";
import { sessionStatus } from "@/lib/status.level.ts";
import { words } from "../../lang/lang.ts";

/** Temp folders and folders that are gone: they wait behind "Temporary & removed" and stay out of search until it is opened. */
export const isAside = (r: Pick<ProjectRow, "kind">): boolean => r.kind === "temp" || r.kind === "missing";

/** The project key the server uses for sessions without a working directory. */
export const UNKNOWN_PROJECT = "(unknown)";
const SAY = words(
  { noFolder: "No project folder", home: "Home directory", recent: "Recent", cost: "Cost", name: "Name", sessions: "Sessions" },
  { noFolder: "Tanpa folder proyek", home: "Folder home", recent: "Terbaru", cost: "Biaya", name: "Nama", sessions: "Session" },
);
/** Display name of a project row. */
export const projectName = (r: Pick<ProjectRow, "project" | "kind" | "name">): string =>
  r.project === UNKNOWN_PROJECT ? SAY().noFolder : r.kind === "home" ? SAY().home : r.name;

/** Sort choices of the toolbar: URL sort key, label and the direction it sorts in. */
export const SORT_CHOICES = [
  { id: "last", get label() { return SAY().recent; }, dir: "desc" },
  { id: "cost", get label() { return SAY().cost; }, dir: "desc" },
  { id: "name", get label() { return SAY().name; }, dir: "asc" },
  { id: "sessions", get label() { return SAY().sessions; }, dir: "desc" },
] as const;

/** One card of the grid: a project, the worktrees of its repo folded under it, and `total` = its usage plus theirs (what the card shows and sorts by). */
export interface ProjectCardModel { row: ProjectRow; worktrees: ProjectRow[]; total: ProjectRow }
/** Extras of each listed project by path, once /api/projects/insights answered. */
export type InsightMap = ReadonlyMap<string, ProjectInsight>;

const USAGE_KEYS = ["sessions", "requests", "input", "output", "cache_read", "cache_write", "cost_usd", "unpriced"] as const;

/** `row` with the usage of `extra` added and the latest activity of all of them. */
export function rollUp(row: ProjectRow, extra: readonly ProjectRow[]): ProjectRow {
  if (!extra.length) return row;
  const out = { ...row };
  for (const r of extra) {
    for (const k of USAGE_KEYS) out[k] += r[k];
    if (r.last_ts && (!out.last_ts || r.last_ts > out.last_ts)) out.last_ts = r.last_ts;
  }
  return out;
}

const SEP = /[\\/]/;
/** A parent row for worktrees whose main repo has no usage of its own: named after the repo folder, no usage, marked `synthetic` ("not opened"). */
function syntheticParent(w: ProjectRow): ProjectRow {
  const repo = w.repo!;
  const cut = Math.max(repo.lastIndexOf("/"), repo.lastIndexOf("\\"));
  return { ...w, project: repo, path_display: repo, name: repo.split(SEP).pop() || repo, parent: cut > 0 ? repo.slice(0, cut) : "/", kind: "project", repo: null, synthetic: true,
    sessions: 0, requests: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, unpriced: 0, last_ts: null, hidden: false };
}

/** Folds each worktree under the listed project whose display path is its repo (a worktree whose repo is not listed gets a made-up "not opened" parent card), then orders cards by `sortKey` over their totals. */
export function foldWorktrees(rows: readonly ProjectRow[], sortKey?: (r: ProjectRow) => number | string, dir: "asc" | "desc" = "desc"): ProjectCardModel[] {
  const byPath = new Map<string, { row: ProjectRow; worktrees: ProjectRow[] }>();
  for (const r of rows) if (r.kind !== "worktree") byPath.set(r.path_display, { row: r, worktrees: [] });
  // A worktree whose repo has no row of its own gets a made-up parent, so it never stands alone.
  for (const r of rows) if (r.kind === "worktree" && r.repo && !byPath.has(r.repo)) byPath.set(r.repo, { row: syntheticParent(r), worktrees: [] });
  const out: { row: ProjectRow; worktrees: ProjectRow[] }[] = [];
  for (const r of rows) {
    const parent = r.kind === "worktree" && r.repo ? byPath.get(r.repo) : undefined;
    if (parent) parent.worktrees.push(r);
    else out.push(r.kind === "worktree" ? { row: r, worktrees: [] } : byPath.get(r.path_display)!);
  }
  for (const c of byPath.values()) if (c.row.synthetic) out.push(c);
  const cards = out.map((c) => ({ ...c, total: rollUp(c.row, c.worktrees) }));
  if (!sortKey) return cards;
  const sign = dir === "asc" ? 1 : -1;
  const cmp = (a: number | string, b: number | string) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)));
  return cards.map((c, i) => ({ c, i })).sort((a, b) => sign * cmp(sortKey(a.c.total), sortKey(b.c.total)) || a.i - b.i).map((x) => x.c);
}

/** Element-wise sum of equal-length series (shorter ones count as 0 past their end). */
export function sumSeries(series: readonly (readonly number[])[]): number[] {
  const len = Math.max(0, ...series.map((s) => s.length));
  return Array.from({ length: len }, (_, i) => series.reduce((a, s) => a + (s[i] ?? 0), 0));
}

/** A card's spark (its own plus its worktrees') and agents (deduped, its own first); undefined until insights load. */
export function cardInsight(c: Pick<ProjectCardModel, "row" | "worktrees">, insights: InsightMap | undefined): { spark: number[]; agents: string[] } | undefined {
  if (!insights) return undefined;
  const all = [c.row, ...c.worktrees].map((r) => insights.get(r.project));
  return { spark: sumSeries(all.map((i) => i?.spark ?? [])), agents: [...new Set(all.flatMap((i) => i?.agents ?? []))] };
}

/**
 * What the header strip shows, over the listed projects (the same rows the cards show, so the numbers add up).
 * `prev` / `delta` / `spark` are undefined until insights load; `delta` null = no baseline; `isNew` = nothing was spent before.
 */
export interface ProjectsSummary { live: number; cost: number; prev?: number | null; delta?: number | null; isNew: boolean; top: ProjectRow | null; topShare: number; cache: number; spark?: number[] }

/** Header strip numbers over the listed projects; spend change and sparkline come from their insights. */
export function projectsSummary(rows: readonly ProjectRow[], insights: InsightMap | undefined, now: number): ProjectsSummary {
  const top = rows.reduce<ProjectRow | null>((a, r) => (!a || r.cost_usd > a.cost_usd ? r : a), null);
  const cost = rows.reduce((a, r) => a + r.cost_usd, 0);
  const ins = insights && rows.map((r) => insights.get(r.project));
  const prev = ins && (ins.some((i) => !i || i.prev_cost_usd === null) ? null : ins.reduce((a, i) => a + (i!.prev_cost_usd ?? 0), 0));
  return {
    live: rows.filter((r) => sessionStatus(r.last_ts, now) === "live").length,
    cost,
    prev,
    delta: prev === undefined ? undefined : fmtDelta(cost, prev),
    isNew: prev === 0 && cost > 0,
    top: top && top.cost_usd > 0 ? top : null,
    topShare: top && cost > 0 ? top.cost_usd / cost : 0,
    cache: projectTotals([...rows]).cache,
    spark: ins && sumSeries(ins.map((i) => i?.spark ?? [])),
  };
}

/** Managers still running (any status but exited), by the project path they run in. */
export function managersByProject(managers: readonly ManagerRow[]): Map<string, ManagerRow[]> {
  const out = new Map<string, ManagerRow[]>();
  for (const m of managers) if (m.status !== "exited") out.set(m.cwd, [...(out.get(m.cwd) ?? []), m]);
  return out;
}

/** Faces for a project: its running managers first, then the agents that worked there, without repeats, at most `max`. */
export function facesOf(agents: readonly string[], managers: readonly ManagerRow[] = [], max = 4): { name: string; manager: boolean }[] {
  const seen = new Set<string>();
  const out: { name: string; manager: boolean }[] = [];
  for (const f of [...managers.map((m) => ({ name: m.agent, manager: true })), ...agents.map((name) => ({ name, manager: false }))]) {
    if (seen.has(f.name) || out.length >= max) continue;
    seen.add(f.name);
    out.push(f);
  }
  return out;
}

/** Links a project offers. `chat` opens its running manager's chat, else a new chat there, whose agent the Workspace resolves (saved pick, project default, Manager); `memoryKey` = its brain key, when it has notes. */
export function projectLinks(project: string, managers: readonly ManagerRow[] = [], range?: string, memoryKey?: string) {
  const live = managers[0];
  return {
    workspace: hashHref("/workspace", { root: project }),
    chat: hashHref("/workspace", live ? { root: project, chat: live.id } : { root: project }),
    sessions: hashHref("/sessions", { project, range }),
    memory: hashHref(memoryKey ? `/memory/${encodeURIComponent(memoryKey)}` : "/memory"),
  };
}
