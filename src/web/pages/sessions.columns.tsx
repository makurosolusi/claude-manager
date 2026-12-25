import type { ReactNode } from "react";
import { Archive, Inbox } from "lucide-react";
import type { SessionListRow } from "../../server/dashboard.types.ts";
import { SelectBox } from "@/components/project.select.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { REASON_LABEL } from "@/lib/sessions.archive.ts";
import type { Column } from "@/components/data.table.tsx";
import { DurationCell, LastActiveCell } from "@/components/session.date.tsx";
import { RowActions, type SessionActions } from "@/components/session.row.actions.tsx";
import { CostWithShare, ModelChip, SessionTitle, StatusDot, TeamFaces } from "@/components/session.row.tsx";
import { TokenCell } from "@/components/token.cell.tsx";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    select: (name: string) => `Select ${name}`, session: (id: string) => `session ${id}`, last: "Last active", team: "Team", actions: "Actions",
    status: "Status", title: "Session", reason: "Reason", model: "Model", requests: "Requests", tokens: "Tokens", cost: "Cost (est.)", costShort: "Cost", duration: "Duration",
  },
  {
    select: (name) => `Pilih ${name}`, session: (id) => `session ${id}`, last: "Terakhir aktif", team: "Tim", actions: "Aksi",
    status: "Status", title: "Session", reason: "Alasan", model: "Model", requests: "Panggilan AI", tokens: "Token", cost: "Biaya (perkiraan)", costShort: "Biaya", duration: "Durasi",
  },
);

/** Checkbox column (write mode only): `header` is the select-all box, `onPick` gets the row and whether Shift was held. */
export function sessionSelectColumn({ selected, header, onPick }: { selected: ReadonlySet<string>; header: ReactNode; onPick: (r: SessionListRow, shift: boolean) => void }): Column<SessionListRow> {
  return {
    id: "select", header, width: "w-10", hideable: false,
    cell: (r) => <SelectBox state={selected.has(r.id) ? "all" : "none"} label={SAY().select(r.title ?? SAY().session(r.id.slice(0, 8)))} onPick={(shift) => onPick(r, shift)} />,
  };
}

/** Why a row of the archived view is archived ("Empty" or "Archived"). */
const ReasonBadge = ({ r }: { r: SessionListRow }) => (r.archived_reason ? <ToneBadge icon={r.archived_reason === "empty" ? Inbox : Archive}>{REASON_LABEL[r.archived_reason]}</ToneBadge> : <span className="text-fg-subtle">—</span>);

/** Plain-text names of the columns whose header is markup, for the View menu. */
export const HEADER_LABEL: Record<string, string> = { get last() { return SAY().last; }, get team() { return SAY().team; }, get actions() { return SAY().actions; } };
// Below sm only select, title and cost show: the title cell's second line carries project, team and age, so a row reads as a card.
const COMPACT = "max-sm:w-px";

/** What the columns need besides the row: the clock, the period's spend and session count (outlier flag), and the row actions. */
export interface SessionColumnsCtx {
  now: number;
  /** The archived view adds a Reason column. */
  reason: boolean;
  /** Titles the Last active header (grouped by day, the sort is fixed). */
  sortHint?: string;
  periodCost: number;
  periodSessions: number;
  actions: SessionActions;
  canWrite: boolean;
  onArchive: (id: string) => void;
}

/** The Sessions columns: status, title + project, team faces, model chip, cost (with the outlier bar), duration, last active and hover actions. */
export function sessionColumns(c: SessionColumnsCtx): Column<SessionListRow>[] {
  const t = SAY();
  return [
    { id: "status", header: <span className="sr-only">{t.status}</span>, cell: (r) => <StatusDot lastTs={r.last_ts} now={c.now} />, width: "w-8", hideBelow: "sm", hideable: false },
    { id: "session", header: t.title, primary: true, cell: (r) => <SessionTitle r={r} now={c.now} /> },
    ...(c.reason ? [{ id: "reason", header: t.reason,cell: (r: SessionListRow) => <ReasonBadge r={r} />, width: "w-28", hideable: false }] : []),
    { id: "team", header: HEADER_LABEL.team, cell: (r) => <TeamFaces r={r} />, sortKey: "agents", width: "w-36", hideBelow: "md" },
    { id: "model", header: t.model, cell: (r) => <ModelChip r={r} />, width: "w-36", hideBelow: "md" },
    { id: "requests", header: t.requests, cell: (r) => fmtInt(r.requests), align: "right", sortKey: "requests", width: "w-20", hideBelow: "wide" },
    { id: "tokens", header: t.tokens,cell: (r) => <TokenCell usage={r} />, align: "right", sortKey: "tokens", width: "w-20", hideBelow: "wide" },
    { id: "cost", header: <><span className="max-sm:hidden">{t.cost}</span><span className="sm:hidden">{t.costShort}</span></>, cell: (r) => <CostWithShare r={r} total={c.periodCost} sessions={c.periodSessions} />, align: "right", sortKey: "cost", width: `w-28 ${COMPACT}`, hideable: false },
    { id: "duration", header: t.duration,cell: (r) => <DurationCell first={r.first_ts} last={r.last_ts} now={c.now} />, align: "right", width: "w-20", hideBelow: "2xl" },
    { id: "last", header: <span title={c.sortHint}>{HEADER_LABEL.last}</span>, cell: (r) => <LastActiveCell iso={r.last_ts} now={c.now} />, align: "right", sortKey: "last", width: "w-32", hideBelow: "sm" },
    { id: "actions", header: <span className="sr-only">{HEADER_LABEL.actions}</span>, cell: (r) => <RowActions r={r} actions={c.actions} canWrite={c.canWrite} onArchive={c.onArchive} />, width: "w-28", hideBelow: "sm", hideable: false },
  ];
}
