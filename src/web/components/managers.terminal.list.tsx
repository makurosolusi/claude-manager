import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { costText } from "@/components/managers.cells.tsx";
import { FailurePanel, type Failure } from "@/components/managers.failure.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Circle } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { terminalStatus, workersLine } from "@/lib/managers.status.ts";

export const TERMINAL_NOTE = "Started with `claude` in a project with a default division. Watch them here; control them in their terminal.";
export const CONTINUE_HELP = "Moves this session to the host so you can chat from any device. Close it in the terminal first.";
export const TERMINAL_TIP = "Started in your terminal; claude-manager can watch it but not stop or resume it";
export const attachCommand = (agentId: string): string => `claude attach ${agentId}`;

interface Props {
  rows: readonly OtherRow[];
  canWrite: boolean;
  busyId: string | null;
  fail: (Failure & { sessionId: string }) | null;
  onContinue: (o: OtherRow, opts?: ContinueOpts) => void;
}

/** The "Terminal" label every outside manager carries, with what that means as its tooltip. */
const TerminalLabel = () => (
  <Tooltip content={TERMINAL_TIP} focusable><span className="inline-flex items-center rounded-md border px-1.5 text-xs text-muted-foreground">Terminal</span></Tooltip>
);

/** Open (read-only view), attach command and Continue; there is no Stop or Resume for a session the host does not own. */
function Actions({ o, canWrite, busyId, onContinue }: Pick<Props, "canWrite" | "busyId" | "onContinue"> & { o: OtherRow }) {
  return (
    <span className="flex flex-wrap items-center gap-1 md:justify-end">
      <a href={hashHref(`/sessions/${encodeURIComponent(o.sessionId)}`)} className={cn(buttonVariants({ variant: "outline", size: "xs" }), "max-md:min-h-11")}>Open</a>
      {canWrite && o.agentId && <CopyButton text={attachCommand(o.agentId)} label="Copy attach command" withLabel />}
      {canWrite && <Button size="xs" variant="outline" title={CONTINUE_HELP} disabled={busyId === o.sessionId} onClick={() => onContinue(o)} className="max-md:min-h-11">{busyId === o.sessionId ? "Working…" : "Continue in dashboard"}</Button>}
    </span>
  );
}

const Name = ({ o }: { o: OtherRow }) => (
  <span className="flex min-w-0 flex-col">
    <span className="flex items-center gap-1.5 font-medium"><AgentAvatar role={o.mainAgent ?? "manager"} size={20} manager decorative /><span className="truncate">{o.title ?? fmtProject(o.cwd)}</span><TerminalLabel /></span>
    <span className="truncate font-mono text-xs text-muted-foreground" title={o.cwd ?? undefined}>{fmtProject(o.cwd)}</span>
  </span>
);

/** Live managers running in a terminal outside the host: watch them here, control them there (or move them to the host). */
export function TerminalManagers({ rows, canWrite, busyId, fail, onContinue }: Props) {
  if (rows.length === 0) return null;
  const failed = fail ? rows.find((o) => o.sessionId === fail.sessionId) : undefined;
  return (
    <section aria-labelledby="terminal-h" className="flex flex-col gap-2">
      <h2 id="terminal-h" className="text-sm font-semibold">Managers in a terminal</h2>
      <p className="text-xs text-muted-foreground">{TERMINAL_NOTE}</p>
      {fail && <FailurePanel fail={fail} busy={busyId !== null} onSuspend={(id) => failed && onContinue(failed, { suspend: id })} onFork={failed && (() => onContinue(failed, { forceFork: true }))} />}
      <div className="hidden rounded-lg border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow><TableHead>Manager</TableHead><TableHead>Status</TableHead><TableHead>Workers</TableHead><TableHead>Cost</TableHead><TableHead>Last activity</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((o) => {
              const st = terminalStatus(o);
              return (
                <TableRow key={o.sessionId}>
                  <TableCell className="max-w-[24rem]"><Name o={o} /></TableCell>
                  <TableCell><ToneBadge tone={st.tone} icon={Circle}>{st.label}</ToneBadge></TableCell>
                  <TableCell className="tabular-nums">{workersLine(o.workers, o.stalledWorkers)}</TableCell>
                  <TableCell className="tabular-nums">{costText(o.todayUsd)}</TableCell>
                  <TableCell><RelativeTime iso={o.lastTs} /></TableCell>
                  <TableCell><Actions o={o} canWrite={canWrite} busyId={busyId} onContinue={onContinue} /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((o) => {
          const st = terminalStatus(o);
          return (
            <li key={o.sessionId} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
              <Name o={o} />
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <ToneBadge tone={st.tone} icon={Circle}>{st.label}</ToneBadge>
                <span>{workersLine(o.workers, o.stalledWorkers)}</span><span>{costText(o.todayUsd)}</span><RelativeTime iso={o.lastTs} />
              </span>
              <Actions o={o} canWrite={canWrite} busyId={busyId} onContinue={onContinue} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
