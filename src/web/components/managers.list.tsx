import type { HealthItem } from "../../server/managers.types.ts";
import { costText, ReasonLine } from "@/components/managers.cells.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { RowMenu } from "@/components/managers.row.menu.tsx";
import { DivisionCell, ProjectCell, SourceBadge, StatusDot, TerminalMenu } from "@/components/managers.unified.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { reasonOf } from "@/lib/managers.reason.ts";
import type { RowCtl } from "@/lib/managers.row.use.ts";
import type { UnifiedRow } from "@/lib/managers.unified.ts";
import type { SelfWork } from "@/lib/selfwork.ts";

export interface ManagerListProps {
  rows: readonly UnifiedRow[];
  /** Accessible name of the table. */
  caption: string;
  canWrite: boolean;
  ctl: RowCtl;
  ask: Ask;
  health: Record<string, HealthItem>;
  selfWork: Record<string, SelfWork>;
  /** Session a Continue in dashboard runs for. */
  busyId: string | null;
  onContinue: (o: OtherRow, opts?: ContinueOpts) => void;
}

const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring rounded-sm";
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

/** The reason under the status: a host row's health or self-work signal, else the state's own line. */
function Reason({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  const m = r.m;
  const reason = m ? reasonOf(r.status, p.health[m.id], p.selfWork[m.id]) : r.status.reason ? { text: r.status.reason, tone: "muted" as const } : null;
  return <ReasonLine r={reason} canWrite={p.canWrite} busy={!!m && p.ctl.busyId === m.id} onAction={(a) => m && p.ctl.health(m, a)} />;
}

/** The ⋯ menu: host rows get the full host menu (Open, Resume, Stop, …), terminal rows Open, Continue and copy commands. Read-only: none. */
function Menu({ r, p, className }: { r: UnifiedRow; p: ManagerListProps; className?: string }) {
  if (!p.canWrite) return null;
  if (r.m) return <RowMenu m={r.m} status={r.status} workers={r.workers ?? 0} ctl={p.ctl} ask={p.ask} className={className} />;
  return r.o ? <TerminalMenu o={r.o} name={r.name} busy={p.busyId === r.o.sessionId} onContinue={p.onContinue} className={className} /> : null;
}

function Row({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  const href = hashHref(r.href);
  return (
    <TableRow className="cursor-pointer" onClick={() => { location.hash = href; }}>
      <TableCell className="max-w-[18rem]"><a href={href} onClick={stop} className={`block min-w-0 ${LINK}`}><ProjectCell r={r} /></a></TableCell>
      <TableCell className="max-w-[10rem]"><DivisionCell r={r} /></TableCell>
      <TableCell onClick={stop} className="cursor-default"><span className="flex flex-col items-start gap-0.5"><StatusDot r={r} pending={r.m ? p.ctl.pending[r.m.id] : undefined} /><Reason r={r} p={p} /></span></TableCell>
      <TableCell className="tabular-nums whitespace-nowrap">{r.workersText}</TableCell>
      <TableCell className="tabular-nums whitespace-nowrap">{costText(r.costUsd)}</TableCell>
      <TableCell><RelativeTime iso={r.lastActivity} /></TableCell>
      <TableCell onClick={stop} className="cursor-default"><SourceBadge source={r.source} /></TableCell>
      <TableCell onClick={stop} className="cursor-default text-right"><Menu r={r} p={p} /></TableCell>
    </TableRow>
  );
}

function Card({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  return (
    <li className="flex items-start gap-1 rounded-lg border bg-card p-3 text-card-foreground">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <a href={hashHref(r.href)} className={`flex min-h-11 items-start justify-between gap-2 ${LINK}`}><ProjectCell r={r} /><span className="shrink-0 pt-0.5"><StatusDot r={r} pending={r.m ? p.ctl.pending[r.m.id] : undefined} /></span></a>
        <Reason r={r} p={p} />
        <span className="flex flex-wrap items-center gap-1.5"><SourceBadge source={r.source} />{r.division && <span className="inline-flex h-5 items-center rounded-full border bg-muted px-2 text-xs font-medium">{r.division}</span>}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{r.workersText} · {costText(r.costUsd)} · <RelativeTime iso={r.lastActivity} /></span>
      </div>
      <Menu r={r} p={p} className="shrink-0" />
    </li>
  );
}

/** Desktop table (md+) and phone cards of the same rows; a row (or its name) opens the manager. */
export function ManagerList(p: ManagerListProps) {
  return (
    <>
      <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
        <Table aria-label={p.caption}>
          <TableHeader>
            <TableRow>
              <TableHead>Project</TableHead><TableHead>Division</TableHead><TableHead>Status</TableHead><TableHead>Workers</TableHead>
              <TableHead>Cost</TableHead><TableHead>Last activity</TableHead><TableHead>Source</TableHead><TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{p.rows.map((r) => <Row key={r.key} r={r} p={p} />)}</TableBody>
        </Table>
      </div>
      <ul aria-label={p.caption} className="flex flex-col gap-2 md:hidden">{p.rows.map((r) => <Card key={r.key} r={r} p={p} />)}</ul>
    </>
  );
}
