import { MessageSquare, PanelRightOpen } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import { FaceStack } from "@/components/face.stack.tsx";
import { costText, ReasonLine } from "@/components/managers.cells.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { RowMenu } from "@/components/managers.row.menu.tsx";
import { LIST_SAY } from "@/components/managers.page.words.ts";
import { teamOf } from "@/components/managers.persona.ts";
import { ManagerCell, SourceBadge, StatusDot, TeamChip, TerminalMenu } from "@/components/managers.unified.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { cn } from "@/lib/cn.ts";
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
  /** Divisions, for faces, colours and rosters; empty until loaded. */
  teams?: readonly DivisionView[];
  /** Live workers per host manager id, for the face stack; a row without falls back to the count. */
  workersOf?: Record<string, readonly WorkerView[] | undefined>;
  /** Opens the peek panel; without it a row click opens the manager's page. */
  onPeek?: (r: UnifiedRow) => void;
}

const LIVE: readonly WorkerView["status"][] = ["running", "stopping", "paused"];
/** Workers of a row that still run. */
export const liveWorkers = (list: readonly WorkerView[] | undefined): WorkerView[] => (list ?? []).filter((w) => LIVE.includes(w.status));

/** Faces of the workers running for a row (each with its activity), the count when only that is known, "—" when none. */
export function WorkersCell({ r, workers }: { r: UnifiedRow; workers?: readonly WorkerView[] }) {
  const live = liveWorkers(workers as WorkerView[] | undefined);
  if (live.length) return <FaceStack bots={live.map((w) => ({ name: w.type, presence: w.status === "running" ? "working" as const : "waiting" as const, act: w.status === "paused" ? "paused" as const : undefined }))} label={LIST_SAY().workingFor(r.name)} size={24} />;
  return <span className="text-muted-foreground">{r.workers ? r.workersText : "—"}</span>;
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
  if (r.m) return <RowMenu m={r.m} status={r.status} warn={p.health[r.m.id]} workers={r.workers ?? 0} ctl={p.ctl} ask={p.ask} className={className} />;
  return r.o ? <TerminalMenu o={r.o} name={r.name} busy={p.busyId === r.o.sessionId} onContinue={p.onContinue} className={className} /> : null;
}

/** Hover and focus actions: peek, and Open chat for a dashboard manager. */
function Quick({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  const t = LIST_SAY();
  return (
    <span className="flex items-center justify-end gap-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
      {r.m && <a href={hashHref(r.href)} aria-label={t.openChatWith(r.name)} title={t.openChat} className={cn(buttonVariants({ size: "icon-sm", variant: "ghost" }), "max-sm:size-11")}><MessageSquare aria-hidden /></a>}
      {p.onPeek && <Button size="icon-sm" variant="ghost" data-peek aria-label={t.peekAt(r.name)} title={t.peek} className="max-sm:size-11" onClick={() => p.onPeek!(r)}><PanelRightOpen aria-hidden /></Button>}
    </span>
  );
}

function Row({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  const href = hashHref(r.href);
  const team = teamOf(r.agent, p.teams);
  return (
    <TableRow className="group cursor-pointer" onClick={() => (p.onPeek ? p.onPeek(r) : (location.hash = href))}>
      {/* The widths keep all eight columns inside a 1280 px window (about 960 px for the table): long text wraps. */}
      <TableCell className="px-1.5 whitespace-normal"><a href={href} onClick={stop} className={`block w-max max-w-44 min-w-0 [&_.truncate]:break-words [&_.truncate]:whitespace-normal ${LINK}`}><ManagerCell r={r} teams={p.teams ?? []} /></a><div onClick={stop} className="mt-1 xl:hidden"><SourceBadge source={r.source} /></div></TableCell>
      <TableCell className="px-1.5"><div className="max-w-28" title={r.division ?? undefined}><TeamChip name={r.division} team={team} /></div></TableCell>
      <TableCell onClick={stop} className="cursor-default px-1.5 whitespace-normal"><span className="flex w-max max-w-44 flex-col items-start gap-0.5"><StatusDot r={r} pending={r.m ? p.ctl.pending[r.m.id] : undefined} /><Reason r={r} p={p} /></span></TableCell>
      <TableCell className="px-1.5 tabular-nums"><WorkersCell r={r} workers={r.m ? p.workersOf?.[r.m.id] : undefined} /></TableCell>
      <TableCell className="px-1.5 whitespace-normal tabular-nums"><span className="block w-max max-w-24">{costText(r.costUsd)}</span></TableCell>
      <TableCell className="px-1.5"><RelativeTime iso={r.lastActivity} /></TableCell>
      <TableCell onClick={stop} className="hidden cursor-default px-1.5 xl:table-cell"><SourceBadge source={r.source} /></TableCell>
      <TableCell onClick={stop} className="cursor-default px-1.5 text-right"><span className="flex items-center justify-end gap-0.5"><Quick r={r} p={p} /><Menu r={r} p={p} /></span></TableCell>
    </TableRow>
  );
}

function Card({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  return (
    <li className="flex items-start gap-1 rounded-lg border bg-card p-3 text-card-foreground">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <a href={hashHref(r.href)} className={`flex min-h-11 items-start justify-between gap-2 ${LINK}`}><ManagerCell r={r} teams={p.teams ?? []} /><span className="shrink-0 pt-0.5"><StatusDot r={r} pending={r.m ? p.ctl.pending[r.m.id] : undefined} /></span></a>
        <Reason r={r} p={p} />
        <span className="flex flex-wrap items-center gap-1.5"><TeamChip name={r.division} team={teamOf(r.agent, p.teams)} /><SourceBadge source={r.source} /><WorkersCell r={r} workers={r.m ? p.workersOf?.[r.m.id] : undefined} /></span>
        <span className="text-xs text-muted-foreground tabular-nums">{costText(r.costUsd)} · <RelativeTime iso={r.lastActivity} /></span>
      </div>
      <span className="flex shrink-0 flex-col items-center">{p.onPeek && <Button size="icon-sm" variant="ghost" aria-label={LIST_SAY().peekAt(r.name)} className="size-11" onClick={() => p.onPeek!(r)}><PanelRightOpen aria-hidden /></Button>}<Menu r={r} p={p} /></span>
    </li>
  );
}

/** Desktop table (md+) and phone cards of the same rows; a row (or its name) opens the manager. */
export function ManagerList(p: ManagerListProps) {
  const t = LIST_SAY();
  return (
    <>
      <div className="hidden overflow-x-auto rounded-lg border bg-card md:block">
        <Table aria-label={p.caption}>
          <TableHeader>
            <TableRow>
              <TableHead className="px-1.5">{t.manager}</TableHead><TableHead className="px-1.5">{t.division}</TableHead><TableHead className="px-1.5">{t.status}</TableHead><TableHead className="px-1.5">{t.helpers}</TableHead>
              <TableHead className="px-1.5">{t.cost}</TableHead><TableHead className="px-1.5 whitespace-normal">{t.lastActivity}</TableHead><TableHead className="hidden px-1.5 xl:table-cell">{t.source}</TableHead><TableHead className="px-1.5 text-right"><span className="sr-only">{t.actions}</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{p.rows.map((r) => <Row key={r.key} r={r} p={p} />)}</TableBody>
        </Table>
      </div>
      <ul aria-label={p.caption} className="flex flex-col gap-2 md:hidden">{p.rows.map((r) => <Card key={r.key} r={r} p={p} />)}</ul>
    </>
  );
}
