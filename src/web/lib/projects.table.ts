import type { ProjectRow } from "../../server/dashboard.types.ts";
import { SESSION_STATUSES } from "../../server/dashboard.types.ts";
import { PROJECT_KINDS } from "../../server/project.path.ts";
import { cacheHitRate } from "@/lib/format.ts";
import { cacheLevel, sessionStatus } from "@/lib/status.level.ts";
import { groupBy, type ClientTableOptions } from "@/lib/table.client.ts";
import { NO_GROUP, type TableSpec } from "@/lib/table.query.ts";
import { words } from "../../lang/lang.ts";

/** Hash route of the Projects page. */
export const PROJECTS_PATH = "/projects";
/** Projects fetched in one call; more than this and the page says it shows the top N by cost. */
export const PROJECTS_FETCH_LIMIT = 200;
/** Group values. The URL default (NO_GROUP) means Folder, so a bare link is grouped; `flat` is the explicit "No grouping". */
export const GROUP_KIND = "kind";
export const GROUP_FLAT = "flat";
/** What the table groups by once the URL value is resolved. */
export type ProjectGroup = "folder" | "kind" | "none";

/** URL group value -> effective grouping (the table itself only knows NO_GROUP = flat). */
export const groupFromUrl = (g: string): ProjectGroup => (g === NO_GROUP ? "folder" : g === GROUP_KIND ? "kind" : "none");
/** Effective grouping -> URL group value. */
export const groupToUrl = (g: string): string => (g === "folder" ? NO_GROUP : g === GROUP_KIND ? GROUP_KIND : GROUP_FLAT);

/** Cache-hit health buckets of the `cache` facet, worst last (thresholds in status.level.ts). */
export const CACHE_HEALTH = ["good", "fair", "poor"] as const;
export type CacheHealth = (typeof CACHE_HEALTH)[number];
const HEALTH_OF = { success: "good", warning: "fair", danger: "poor" } as const;
/** Cache-hit health of a project's usage. */
export const cacheHealth = (r: Pick<ProjectRow, "input" | "cache_read" | "cache_write">): CacheHealth => HEALTH_OF[cacheLevel(cacheHitRate(r)) as keyof typeof HEALTH_OF];

/** URL spec of the Projects page: default order is most recent activity first; default grouping (List) is Folder. */
export const PROJECTS_SPEC: TableSpec = {
  sorts: ["last", "cost", "name", "sessions", "requests", "tokens"],
  defaultSort: "last",
  defaultDir: "desc",
  groups: [NO_GROUP, GROUP_KIND, GROUP_FLAT],
  facets: { status: SESSION_STATUSES, kind: PROJECT_KINDS, cache: CACHE_HEALTH },
};

/** Total tokens of a usage row (input + output + both cache kinds). */
export const tokensOf = (r: Pick<ProjectRow, "input" | "output" | "cache_read" | "cache_write">) => r.input + r.output + r.cache_read + r.cache_write;

const dirOf = (display: string) => (display.lastIndexOf("/") > 0 ? display.slice(0, display.lastIndexOf("/")) : display.startsWith("/") ? "/" : display);

/** Folder a project is listed under; a worktree with a known repo sits in its repo's folder, next to the repo. */
export const folderOf = (r: Pick<ProjectRow, "kind" | "repo" | "parent">): string => (r.kind === "worktree" && r.repo ? dirOf(r.repo) : r.parent);

const SAY = words(
  { other: "Outside home", temp: "Temporary directories", missing: "Removed folders", home: "Home directory (~)" },
  { other: "Di luar folder home", temp: "Folder sementara", missing: "Folder yang sudah dihapus", home: "Folder home (~)" },
);
/** Named buckets for kinds whose literal parent folder means nothing; each has a fixed label and sorts after folder groups in this order. */
export const BUCKETS = {
  other: { get label() { return SAY().other; }, rank: 1 },
  temp: { get label() { return SAY().temp; }, rank: 2 },
  missing: { get label() { return SAY().missing; }, rank: 2 },
  home: { get label() { return SAY().home; }, rank: 3 },
} as const;
type BucketKind = keyof typeof BUCKETS;

/** Folder-grouping bucket of a project: project/worktree use their folder, other kinds a named bucket (never a literal parent). */
export function bucketOf(r: Pick<ProjectRow, "kind" | "repo" | "parent">): { key: string; label: string; rank: number } {
  if (r.kind in BUCKETS) { const b = BUCKETS[r.kind as BucketKind]; return { key: r.kind, label: b.label, rank: b.rank }; }
  const folder = folderOf(r);
  return { key: folder, label: folder, rank: 0 };
}

/** Rows regrouped by bucket: folder groups first (by cost, highest first), then Outside home, Temporary directories and Home. */
export function orderBuckets(rows: ProjectRow[]): ProjectRow[] {
  const rankOf = (g: ProjectRow[]) => bucketOf(g[0]!).rank;
  return groupBy(rows, (r) => bucketOf(r).key).map((g) => ({ g: g.rows, cost: projectTotals(g.rows).cost })).sort((a, b) => rankOf(a.g) - rankOf(b.g) || b.cost - a.cost).flatMap((x) => x.g);
}

/** Rows regrouped so each group is contiguous and groups run by total cost, highest first (row order inside a group is kept). */
export function orderGroups(rows: ProjectRow[], key: (r: ProjectRow) => string): ProjectRow[] {
  return groupBy(rows, key).map((g) => ({ g, cost: projectTotals(g.rows).cost })).sort((a, b) => b.cost - a.cost).flatMap((x) => x.g.rows);
}

/** Search, facet and sort accessors for projects; `now` decides each project's live/idle/ended status. */
export function projectTableOptions(now: number): ClientTableOptions<ProjectRow> {
  return {
    text: (r) => `${r.path_display} ${r.name}`,
    facets: { status: (r) => sessionStatus(r.last_ts, now), kind: (r) => r.kind, cache: cacheHealth },
    sort: {
      cost: (r) => r.cost_usd,
      name: (r) => r.name.toLowerCase(),
      sessions: (r) => r.sessions,
      requests: (r) => r.requests,
      tokens: tokensOf,
      last: (r) => r.last_ts ?? "",
    },
  };
}

/** Page layouts: cards (default), the dense table, or the folder tree. */
export const PROJECT_VIEWS = ["grid", "list", "tree"] as const;
export type ProjectsView = (typeof PROJECT_VIEWS)[number];

/** Page layout read from the URL: `view=list|tree` (default grid), `temp=1` shows temp dirs, `hidden=1` lists hidden projects, `open=<path>` opens a project's panel. */
export interface ProjectsMode { view: ProjectsView; temp: boolean; hidden: boolean; open: string | null }
export const parseProjectsMode = (p: URLSearchParams): ProjectsMode => {
  const v = p.get("view");
  return { view: v === "list" || v === "tree" ? v : "grid", temp: p.get("temp") === "1", hidden: p.get("hidden") === "1", open: p.get("open") || null };
};
/** URL params for a mode change; defaults are left out. */
export const projectsModeParams = (m: Partial<ProjectsMode>): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {};
  if (m.view !== undefined) out.view = m.view === "grid" ? undefined : m.view;
  if (m.temp !== undefined) out.temp = m.temp ? "1" : undefined;
  if (m.hidden !== undefined) out.hidden = m.hidden ? "1" : undefined;
  if (m.open !== undefined) out.open = m.open ?? undefined;
  return out;
};

/** What a key on a tree row does: move focus to a row index, expand/collapse the focused row, toggle its selection, or open it. */
export type TreeKeyAction = { focus: number } | { expand: string } | { collapse: string } | { select: true } | { open: true } | null;

/** Treegrid keys over visible rows (`level`, `open`, children count): ↑/↓/Home/End move, → expands or enters, ← collapses or goes up, Space selects, Enter opens. */
export function treeKey(rows: readonly { level: number; open: boolean; node: { id: string; children: unknown[] } }[], i: number, key: string): TreeKeyAction {
  const r = rows[i];
  if (!r) return null;
  if (key === "ArrowDown") return i + 1 < rows.length ? { focus: i + 1 } : null;
  if (key === "ArrowUp") return i > 0 ? { focus: i - 1 } : null;
  if (key === "Home") return { focus: 0 };
  if (key === "End") return { focus: rows.length - 1 };
  if (key === " ") return { select: true };
  if (key === "Enter") return { open: true };
  const kids = r.node.children.length > 0;
  if (key === "ArrowRight") return !kids ? null : r.open ? { focus: i + 1 } : { expand: r.node.id };
  if (key === "ArrowLeft") {
    if (kids && r.open) return { collapse: r.node.id };
    for (let j = i - 1; j >= 0; j--) if (rows[j]!.level < r.level) return { focus: j };
  }
  return null;
}

/** Subtotals of a set of projects (used for group headers). */
export function projectTotals(rows: ProjectRow[]) {
  const sum = (f: (r: ProjectRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const read = sum((r) => r.cache_read), write = sum((r) => r.cache_write), input = sum((r) => r.input);
  return {
    sessions: sum((r) => r.sessions),
    requests: sum((r) => r.requests),
    tokens: sum(tokensOf),
    cost: sum((r) => r.cost_usd),
    cache: cacheHitRate({ input, cache_read: read, cache_write: write }),
    last: rows.reduce<string | null>((a, r) => (r.last_ts && (!a || r.last_ts > a) ? r.last_ts : a), null),
  };
}
