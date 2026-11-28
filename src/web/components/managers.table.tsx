import type { ManagerRecord } from "../../host/host.types.ts";
import { costText, HealthDot, ProjectCell, StatusBadge, workersText } from "@/components/managers.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { fmtRelative } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { RowSummary } from "@/lib/managers.live.ts";
import type { Severity } from "../../host/health.ts";
import { useNow } from "@/lib/now.ts";

export interface ManagersViewProps {
  rows: readonly ManagerRecord[];
  home: string | null;
  summaries: Record<string, RowSummary>;
  health: Record<string, Severity>;
}

const href = (m: ManagerRecord) => hashHref(`/managers/${encodeURIComponent(m.id)}`);
const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Desktop table: pinned first (caller sorts); the project cell is the row's link, the whole row is clickable. */
export function ManagersTable({ rows, home, summaries, health }: ManagersViewProps) {
  return (
    <div className="hidden rounded-lg border md:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Project</TableHead><TableHead>Status</TableHead><TableHead>Health</TableHead>
            <TableHead>Workers</TableHead><TableHead>Cost</TableHead><TableHead>Last activity</TableHead>
            <TableHead className="hidden lg:table-cell">Mode</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((m) => (
            <TableRow key={m.id} className="cursor-pointer" onClick={() => { location.hash = href(m); }}>
              <TableCell className="max-w-[28rem]"><a href={href(m)} onClick={(e) => e.stopPropagation()} className={`block min-w-0 ${LINK}`}><ProjectCell m={m} home={home} /></a></TableCell>
              <TableCell><StatusBadge m={m} /></TableCell>
              <TableCell><HealthDot severity={health[m.id]} /></TableCell>
              <TableCell className="tabular-nums">{workersText(summaries[m.id])}</TableCell>
              <TableCell className="tabular-nums">{costText(summaries[m.id])}</TableCell>
              <TableCell><RelativeTime iso={m.lastEventAt ?? m.createdAt} /></TableCell>
              <TableCell className="hidden capitalize lg:table-cell">{m.mode}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Phone cards: project, status, then "2 workers · $0.42 · 3m ago". */
export function ManagerCards({ rows, home, summaries, health }: ManagersViewProps) {
  const now = useNow();
  return (
    <ul className="flex flex-col gap-2 md:hidden">
      {rows.map((m) => (
        <li key={m.id}>
          <a href={href(m)} className={`flex min-h-11 flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground ${LINK}`}>
            <span className="flex items-start justify-between gap-2">
              <ProjectCell m={m} home={home} />
              <span className="flex shrink-0 items-center gap-2"><HealthDot severity={health[m.id]} /><StatusBadge m={m} /></span>
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {workersText(summaries[m.id])} · {costText(summaries[m.id])} · {fmtRelative(m.lastEventAt ?? m.createdAt, now)}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
