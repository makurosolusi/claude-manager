import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { FailurePanel, type Failure } from "@/components/managers.failure.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { Circle } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { terminalStatus, workersLine } from "@/lib/managers.status.ts";

export const TERMINAL_NOTE = "Started with `claude --agent manager`. Watch them here; control them in their terminal.";
export const CONTINUE_HELP = "Moves this session to the host so you can chat from any device. Close it in the terminal first.";
export const attachCommand = (agentId: string): string => `claude attach ${agentId}`;

interface Props {
  rows: readonly OtherRow[];
  canWrite: boolean;
  busyId: string | null;
  fail: (Failure & { sessionId: string }) | null;
  onContinue: (o: OtherRow, opts?: ContinueOpts) => void;
}

/** Managers running in a terminal outside the host: watch them here, control them there (or move them to the host). */
export function TerminalManagers({ rows, canWrite, busyId, fail, onContinue }: Props) {
  if (rows.length === 0) return null;
  const failed = fail ? rows.find((o) => o.sessionId === fail.sessionId) : undefined;
  return (
    <section aria-labelledby="terminal-h" className="flex flex-col gap-2">
      <h2 id="terminal-h" className="text-sm font-semibold">Managers in a terminal</h2>
      <p className="text-xs text-muted-foreground">{TERMINAL_NOTE}{canWrite && <> {CONTINUE_HELP}</>}</p>
      {fail && <FailurePanel fail={fail} busy={busyId !== null} onSuspend={(id) => failed && onContinue(failed, { suspend: id })} onFork={failed && (() => onContinue(failed, { forceFork: true }))} />}
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow><TableHead>Manager</TableHead><TableHead>Status</TableHead><TableHead>Workers</TableHead><TableHead>Last activity</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((o) => {
              const st = terminalStatus(o);
              return (
                <TableRow key={o.sessionId}>
                  <TableCell className="max-w-[24rem]"><span className="flex min-w-0 flex-col"><span className="flex items-center gap-1.5 font-medium"><AgentAvatar role={o.mainAgent ?? "manager"} size={20} manager decorative /><span className="truncate">{o.title ?? fmtProject(o.cwd)}</span></span><span className="truncate font-mono text-xs text-muted-foreground" title={o.cwd ?? undefined}>{fmtProject(o.cwd)}</span></span></TableCell>
                  <TableCell><ToneBadge tone={st.tone} icon={Circle}>{st.label}</ToneBadge></TableCell>
                  <TableCell className="tabular-nums">{workersLine(o.workers, o.stalledWorkers)}</TableCell>
                  <TableCell><RelativeTime iso={o.lastTs} /></TableCell>
                  <TableCell>
                    <span className="flex flex-wrap items-center justify-end gap-1">
                      <a href={hashHref(`/sessions/${encodeURIComponent(o.sessionId)}`)} className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "max-sm:min-h-11")}>View</a>
                      {canWrite && o.agentId && <CopyButton text={attachCommand(o.agentId)} label="Copy attach command" withLabel />}
                      {canWrite && <Button size="xs" variant="outline" disabled={busyId === o.sessionId} onClick={() => onContinue(o)} className="max-sm:min-h-11">{busyId === o.sessionId ? "Working…" : "Continue in dashboard"}</Button>}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
