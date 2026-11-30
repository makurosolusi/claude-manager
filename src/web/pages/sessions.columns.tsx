import type { ReactNode } from "react";
import { Archive, Inbox } from "lucide-react";
import type { SessionListRow, SessionRow } from "../../server/dashboard.types.ts";
import { SelectBox } from "@/components/project.select.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { REASON_LABEL } from "@/lib/sessions.archive.ts";
import { CostCell } from "@/components/cost.cell.tsx";
import type { Column } from "@/components/data.table.tsx";
import { ModelBadge } from "@/components/model.badge.tsx";
import { AbsoluteTime, DurationCell, LastActiveCell } from "@/components/session.date.tsx";
import { RoleBadge } from "@/components/role.badge.tsx";
import { RerouteMark } from "@/components/reroute.badge.tsx";
import { SessionCell } from "@/components/session.cell.tsx";
import { SessionStatusBadge } from "@/components/status.badge.tsx";
import { TokenCell } from "@/components/token.cell.tsx";
import { TONE_CLASSES, type RoleMeta } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { cacheHitRate, fmtInt, fmtPct } from "@/lib/format.ts";
import { cacheLevel } from "@/lib/status.level.ts";

/** Role shown for sessions without a named main agent. */
const DEFAULT_ROLE = "main";
const Dash = () => <span className="text-fg-subtle">—</span>;

/** Checkbox column (write mode only): `header` is the select-all box, `onPick` gets the row and whether Shift was held. */
export function sessionSelectColumn({ selected, header, onPick }: { selected: ReadonlySet<string>; header: ReactNode; onPick: (r: SessionRow, shift: boolean) => void }): Column<SessionRow> {
  return {
    id: "select", header, width: "w-10", hideable: false,
    cell: (r) => <SelectBox state={selected.has(r.id) ? "all" : "none"} label={`Select ${r.title?.trim() || `session ${r.id.slice(0, 8)}`}`} onPick={(shift) => onPick(r, shift)} />,
  };
}

/** Why a row of the archived view is archived ("Empty" or "Archived"). */
const ReasonBadge = ({ r }: { r: SessionListRow }) => (r.archived_reason ? <ToneBadge icon={r.archived_reason === "empty" ? Inbox : Archive}>{REASON_LABEL[r.archived_reason]}</ToneBadge> : <Dash />);

/** Plain-text names of the columns whose header is markup, for the View menu. */
export const HEADER_LABEL: Record<string, string> = { last: "Last active" };
// Below sm only select, title and cost show. Last active hides there because each row's second line already shows the
// age (SessionCell), and the day header needs the width; cost shrinks to its content (w-px + nowrap, header "Cost").
const COMPACT = "max-sm:w-px";

/** The Sessions columns (§5.1 plus Started and Duration; a Reason column in the archived view); `now` drives status, `roles` the custom-role colours, `sortHint` titles the Last active header. */
export function sessionColumns(now: number, roles?: readonly RoleMeta[], hrefOf?: (r: SessionRow) => string, reason = false, sortHint?: string): Column<SessionRow>[] {
  return [
    { id: "status", header: <span className="sr-only">Status</span>, cell: (r) => <SessionStatusBadge lastTs={r.last_ts} now={now} iconOnly />, width: "w-10", hideBelow: "sm" },
    { id: "session", header: "Session", primary: true, cell: (r) => <SessionCell id={r.id} title={r.title} projectCwd={r.project_cwd} href={hrefOf?.(r)} lastTs={r.last_ts} now={now} /> },
    ...(reason ? [{ id: "reason", header: "Reason", cell: (r: SessionRow) => <ReasonBadge r={r as SessionListRow} />, width: "w-28", hideable: false }] : []),
    { id: "model", header: "Model", cell: (r) => (r.model ? (
      <span className="inline-flex max-w-full items-center gap-1.5">
        <ModelBadge model={r.model} extra={r.models > 1 ? `+${r.models - 1}` : undefined} />
        <RerouteMark count={r.rerouted} total={r.requests} />
      </span>
    ) : <Dash />), width: "w-44", hideBelow: "md" },
    { id: "role", header: "Role", cell: (r) => <RoleBadge role={r.main_agent ?? DEFAULT_ROLE} roles={roles} />, width: "w-32", hideBelow: "lg" },
    { id: "agents", header: "Agents", cell: (r) => <span className={cn(!r.agents && "text-fg-subtle")}>{fmtInt(r.agents)}</span>, align: "right", sortKey: "agents", width: "w-16", hideBelow: "md" },
    { id: "requests", header: "Requests", cell: (r) => fmtInt(r.requests), align: "right", sortKey: "requests", width: "w-20", hideBelow: "md" },
    { id: "tokens", header: "Tokens", cell: (r) => <TokenCell usage={r} />, align: "right", sortKey: "tokens", width: "w-20", hideBelow: "sm" },
    { id: "cache", header: "Cache hit", cell: (r) => <span className={cn("tabular-nums", TONE_CLASSES[cacheLevel(cacheHitRate(r))].text)}>{fmtPct(cacheHitRate(r))}</span>, align: "right", width: "w-20", hideBelow: "wide" },
    { id: "cost", header: <><span className="max-sm:hidden">Cost (est.)</span><span className="sm:hidden">Cost</span></>, cell: (r) => <CostCell usd={r.cost_usd} unpriced={r.unpriced} />, align: "right", sortKey: "cost", width: cn("w-28", COMPACT), hideable: false },
    { id: "started", header: "Started", cell: (r) => <AbsoluteTime iso={r.first_ts} now={now} />, align: "right", width: "w-36", hideBelow: "wide" },
    { id: "last", header: <span title={sortHint}>{HEADER_LABEL.last}</span>, cell: (r) => <LastActiveCell iso={r.last_ts} now={now} />, align: "right", sortKey: "last", width: "w-32", hideBelow: "sm" },
    { id: "duration", header: "Duration", cell: (r) => <DurationCell first={r.first_ts} last={r.last_ts} now={now} />, align: "right", width: "w-24", hideBelow: "wide" },
  ];
}
