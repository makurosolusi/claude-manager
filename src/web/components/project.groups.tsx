import { FolderTree, Gauge, Hourglass, House, Folder } from "lucide-react";
import type { ProjectRow } from "../../server/dashboard.types.ts";
import { SESSION_STATUSES } from "../../server/dashboard.types.ts";
import { PROJECT_KINDS } from "../../server/project.path.ts";
import type { ClientGrouping } from "@/components/client.table.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { KIND_META, KindBadge } from "@/components/project.cells.tsx";
import { NAV_ICON, STATUS_ICON } from "@/lib/icon.map.ts";
import { STATUS_TONE } from "@/lib/status.level.ts";
import { facetOptions, type TableView } from "@/lib/use.table.view.ts";
import { CacheText } from "@/components/projects.columns.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt, fmtTokens } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { bucketOf, CACHE_HEALTH, projectTotals, type ProjectGroup } from "@/lib/projects.table.ts";

const SAY = words(
  { folder: "Folder", kind: "Kind", none: "No grouping", status: "Status", cache: "Cache hit", live: "Live", idle: "Idle", ended: "Ended", good: "Good", fair: "Fair", poor: "Poor" },
  { folder: "Folder", kind: "Jenis", none: "Tanpa kelompok", status: "Status", cache: "Cache hit", live: "Aktif", idle: "Diam", ended: "Selesai", good: "Baik", fair: "Cukup", poor: "Buruk" },
);
const groupOption = (value: ProjectGroup) => ({ value, get label() { return SAY()[value]; } });
/** Group dropdown choices, in resolved values (the page maps them to and from URL values). */
export const PROJECT_GROUP_OPTIONS: { value: ProjectGroup; label: string }[] = [groupOption("folder"), groupOption("kind"), groupOption("none")];

const CACHE_TONE = { good: "success", fair: "warning", poor: "danger" } as const;

/** Status, Kind and Cache hit facets of the Projects toolbar (every layout), with counts from the client table run. */
export function projectFacets(view: TableView, counts: Record<string, Map<string, number>> | undefined): FacetDef[] {
  const { filters } = view.state;
  return [{
    id: "status",
    label: SAY().status,
    icon: STATUS_ICON.live,
    options: facetOptions(SESSION_STATUSES.map((v) => ({ value: v, label: SAY()[v],icon: STATUS_ICON[v], tone: STATUS_TONE[v] })), counts?.status),
    selected: filters.status ?? [],
    onChange: (next: string[]) => view.go({ filters: { ...filters, status: next } }),
  }, {
    id: "kind",
    label: SAY().kind,
    icon: NAV_ICON.projects,
    options: facetOptions(PROJECT_KINDS.map((v) => ({ value: v, label: KIND_META[v].label, icon: KIND_META[v].icon, tone: KIND_META[v].tone })), counts?.kind),
    selected: filters.kind ?? [],
    onChange: (next: string[]) => view.go({ filters: { ...filters, kind: next } }),
  }, {
    id: "cache",
    label: SAY().cache,
    icon: Gauge,
    options: facetOptions(CACHE_HEALTH.map((v) => ({ value: v, label: SAY()[v],tone: CACHE_TONE[v] })), counts?.cache),
    selected: filters.cache ?? [],
    onChange: (next: string[]) => view.go({ filters: { ...filters, cache: next } }),
  }];
}

/** Grouping rule of the Projects table for the resolved `mode`: by folder (worktrees beside their repo) or by kind. */
export function projectGrouping(mode: ProjectGroup): ClientGrouping<ProjectRow> {
  return {
    options: PROJECT_GROUP_OPTIONS,
    of: (r) => {
      if (mode === "kind") return { key: r.kind, label: <KindBadge kind={r.kind} repo={null} /> };
      const b = bucketOf(r);
      const Icon = b.key === "temp" ? Hourglass : b.key === "home" ? House : b.key === "other" ? Folder : FolderTree;
      // Named buckets show their label; the tooltip of the temp bucket carries the real tmp path.
      const named = b.rank > 0;
      return {
        key: b.key,
        label: (
          <span className={`flex min-w-0 items-center gap-2 text-xs ${named ? "font-medium" : "font-mono"}`} title={b.key === "temp" ? r.parent : b.label}>
            <Icon aria-hidden className={`size-4 shrink-0 ${b.key === "temp" ? TONE_CLASSES.warning.text : "text-muted-foreground"}`} />
            {named ? <span className="truncate">{b.label}</span> : <span className="truncate [direction:rtl]"><bdi>{b.label}</bdi></span>}
          </span>
        ),
      };
    },
    totals: (rows) => {
      const t = projectTotals(rows);
      return { sessions: fmtInt(t.sessions), requests: fmtInt(t.requests), tokens: fmtTokens(t.tokens), cache: <CacheText ratio={t.cache} />, cost: <CostCell usd={t.cost} />, last: <RelativeTime iso={t.last} /> };
    },
  };
}
