import type { BudgetState } from "../../host/host.types.ts";
import type { HealthItem, ManagerRow } from "../../server/managers.types.ts";
import { costText, NameCell, ReasonLine, RunsIn, StatusBadge } from "@/components/managers.cells.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { RowMenu } from "@/components/managers.row.menu.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { fmtRelative } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { RowSummary } from "@/lib/managers.live.ts";
import { reasonOf } from "@/lib/managers.reason.ts";
import type { RowCtl } from "@/lib/managers.row.use.ts";
import { managerStatus, workersLine } from "@/lib/managers.status.ts";
import type { SelfWork } from "@/lib/selfwork.ts";
import { useNow } from "@/lib/now.ts";

export interface ManagersViewProps {
  rows: readonly ManagerRow[];
  home: string | null;
  summaries: Record<string, RowSummary>;
  /** Today's spend per manager; undefined while unknown. */
  spent?: BudgetState["perManager"];
  health: Record<string, HealthItem>;
  selfWork: Record<string, SelfWork>;
  canWrite: boolean;
  ctl: RowCtl;
  ask: Ask;
}

const href = (m: ManagerRow) => hashHref(`/managers/${encodeURIComponent(m.id)}`);
const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Everything one row shows, from the record plus live data. */
function useRow(p: ManagersViewProps, m: ManagerRow) {
  const now = useNow();
  const s = p.summaries[m.id];
  // An Agent call that runs in the background ends at once, so the heartbeats are counted too.
  // A manager that is not running has none, whatever its last events said.
  const off = m.status === "suspended" || m.status === "exited";
  const workers = off ? 0 : Math.max(s?.workers ?? 0, m.workers ?? 0);
  const status = managerStatus(m, now, workers);
  const reason = <ReasonLine r={reasonOf(status, p.health[m.id], p.selfWork[m.id])} canWrite={p.canWrite} busy={p.ctl.busyId === m.id} onAction={(a) => p.ctl.health(m, a)} />;
  const menu = (className?: string) => p.canWrite && <RowMenu m={m} status={status} workers={workers} ctl={p.ctl} ask={p.ask} className={className} />;
  return { now, status, cost: costText(p.spent?.[m.id]?.spentTodayUsd), workers: workersLine(s || m.workers !== undefined ? workers : undefined, m.stalledWorkers), reason, menu };
}

function Row(p: ManagersViewProps & { m: ManagerRow }) {
  const { m } = p;
  const r = useRow(p, m);
  return (
    <TableRow className="cursor-pointer" onClick={() => { location.hash = href(m); }}>
      <TableCell className="max-w-[24rem]"><a href={href(m)} onClick={(e) => e.stopPropagation()} className={`block min-w-0 ${LINK}`}><NameCell m={m} home={p.home} /></a></TableCell>
      <TableCell onClick={(e) => e.stopPropagation()} className="cursor-default"><span className="flex flex-col items-start gap-1"><StatusBadge s={r.status} />{r.reason}</span></TableCell>
      <TableCell className="tabular-nums">{r.workers}</TableCell>
      <TableCell className="tabular-nums">{r.cost}</TableCell>
      <TableCell><RelativeTime iso={m.lastEventAt ?? m.createdAt} /></TableCell>
      <TableCell className="hidden lg:table-cell"><RunsIn mode={m.mode} /></TableCell>
      <TableCell onClick={(e) => e.stopPropagation()} className="cursor-default text-right">{r.menu()}</TableCell>
    </TableRow>
  );
}

/** Desktop table inside a card (scrolls sideways when narrow); the name is the row's link and the whole row opens it. */
export function ManagersTable(p: ManagersViewProps) {
  return (
    <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Manager</TableHead><TableHead>Status</TableHead><TableHead>Workers</TableHead><TableHead>Cost</TableHead><TableHead>Last activity</TableHead>
            <TableHead className="hidden lg:table-cell">Runs in</TableHead><TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{p.rows.map((m) => <Row key={m.id} {...p} m={m} />)}</TableBody>
      </Table>
    </div>
  );
}

function Card(p: ManagersViewProps & { m: ManagerRow }) {
  const { m } = p;
  const r = useRow(p, m);
  return (
    <li className="flex items-start gap-1 rounded-lg border bg-card p-3 text-card-foreground">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <a href={href(m)} className={`flex min-h-11 items-start justify-between gap-2 ${LINK}`}><NameCell m={m} home={p.home} /><span className="shrink-0"><StatusBadge s={r.status} /></span></a>
        {r.reason}
        <span className="text-xs text-muted-foreground tabular-nums">{r.workers} · {r.cost} · {fmtRelative(m.lastEventAt ?? m.createdAt, r.now)}</span>
      </div>
      {r.menu("shrink-0")}
    </li>
  );
}

/** Phone cards: name and status, the reason, then "3 running · est. $0.42 · 3m ago"; the menu button is 44 px. */
export const ManagerCards = (p: ManagersViewProps) => <ul className="flex flex-col gap-2 md:hidden">{p.rows.map((m) => <Card key={m.id} {...p} m={m} />)}</ul>;
