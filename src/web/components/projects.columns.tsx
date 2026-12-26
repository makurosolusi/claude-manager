import type { ProjectRow } from "../../server/dashboard.types.ts";
import { CostCell } from "@/components/cost.cell.tsx";
import type { Column } from "@/components/data.table.tsx";
import { CopyPath, ProjectCell } from "@/components/project.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ShareBar } from "@/components/share.bar.tsx";
import { SessionStatusBadge } from "@/components/status.badge.tsx";
import { TokenCell } from "@/components/token.cell.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { cacheHitRate, fmtInt, fmtPct } from "@/lib/format.ts";
import type { Agg } from "@/lib/projects.tree.ts";
import { CACHE_GOOD, CACHE_POOR, cacheLevel } from "@/lib/status.level.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    status: "Status", sessions: "Sessions", requests: "Requests", tokens: "Tokens", cache: "Cache hit", cost: "Cost (est.)", share: "Share", last: "Last active",
    project: "Project", copyPath: "Copy path",
    cacheTip: (good: number, fair: number) => `Cache hit: ${good}%+ good, ${fair}%+ fair, below that poor`,
  },
  {
    status: "Status", sessions: "Session", requests: "Panggilan AI", tokens: "Token", cache: "Cache hit", cost: "Biaya (perk.)", share: "Porsi", last: "Terakhir aktif",
    project: "Proyek", copyPath: "Salin path",
    cacheTip: (good, fair) => `Cache hit: ${good}%+ baik, ${fair}%+ cukup, di bawahnya buruk`,
  },
);
const hideable = (id: "status" | "sessions" | "requests" | "tokens" | "cache" | "share" | "last") => ({ id, get label() { return SAY()[id]; } });

/** Columns the View menu may hide (the Project column always stays). */
export const PROJECT_HIDEABLE = [hideable("status"), hideable("sessions"), hideable("requests"), hideable("tokens"), hideable("cache"), hideable("share"), hideable("last")];

/** Cache-hit ratio, coloured only when it is not good (the number is the second cue). */
export function CacheText({ ratio }: { ratio: number }) {
  const tone = cacheLevel(ratio);
  return <span title={SAY().cacheTip(CACHE_GOOD * 100, CACHE_POOR * 100)}className={cn("tabular-nums", tone !== "success" && TONE_CLASSES[tone].text)}>{fmtPct(ratio)}</span>;
}

/** Usage a column reads: a project row, or a tree node's subtree sum. */
export type UsageOf = Omit<Agg, "count">;

/** Status and usage columns over whatever `u` reads from a row; shared by the List table and the Tree view. */
export function usageColumns<T>(u: (r: T) => UsageOf, totalCost: number, now: number): Column<T>[] {
  const t = SAY();
  return [
    { id: "status", header: t.status, cell: (r) => <SessionStatusBadge lastTs={u(r).last_ts} now={now} />, width: "w-24", hideBelow: "sm" },
    { id: "sessions", header: t.sessions, cell: (r) => fmtInt(u(r).sessions), align: "right", sortKey: "sessions", width: "w-20", hideBelow: "sm" },
    { id: "requests", header: t.requests, cell: (r) => fmtInt(u(r).requests), align: "right", sortKey: "requests", width: "w-24", hideBelow: "md" },
    { id: "tokens", header: t.tokens, cell: (r) => <TokenCell usage={u(r)} />, align: "right", sortKey: "tokens", width: "w-20", hideBelow: "sm" },
    { id: "cache", header: t.cache, cell: (r) => <CacheText ratio={cacheHitRate(u(r))} />, align: "right", width: "w-20", hideBelow: "lg" },
    { id: "cost", header: t.cost, cell: (r) => <CostCell usd={u(r).cost_usd} unpriced={u(r).unpriced} />, align: "right", sortKey: "cost", width: "w-28" },
    { id: "share", header: t.share, cell: (r) => <ShareBar share={totalCost > 0 ? u(r).cost_usd / totalCost : 0} />, align: "right", width: "w-36", hideBelow: "md" },
    { id: "last", header: t.last, cell: (r) => <RelativeTime iso={u(r).last_ts} />, align: "right", sortKey: "last", width: "w-24" },
  ];
}

/** Projects table columns; `totalCost` is the cost sum of every loaded project (denominator of Share) and `now` drives status. */
export function projectColumns(totalCost: number, now: number): Column<ProjectRow>[] {
  return [
    { id: "project", header: SAY().project, cell: (r) => <ProjectCell r={r} />, primary: true },
    { id: "copy", header: <span className="sr-only">{SAY().copyPath}</span>,cell: (r) => <CopyPath r={r} />, width: "w-10", hideable: false, hideBelow: "sm" },
    ...usageColumns<ProjectRow>((r) => r, totalCost, now),
  ];
}

/** Phones: the name column sticks to the left while the table scrolls sideways (classes are literal so Tailwind sees them). */
const STICKY_NAME = "max-sm:sticky max-sm:left-0 max-sm:z-[5] max-sm:min-w-40 max-sm:bg-[var(--table-bg,var(--background))]";

/** List-view columns for phones: every column stays (the table scrolls horizontally) and the name column is sticky. */
export function scrollingColumns<T>(columns: Column<T>[]): Column<T>[] {
  return columns.map((c) => (c.primary ? { ...c, width: cn(c.width, STICKY_NAME) } : { ...c, hideBelow: undefined }));
}
