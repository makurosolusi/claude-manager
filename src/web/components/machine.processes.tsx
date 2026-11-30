import type { ReactNode } from "react";
import type { ProcRow } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";
import { fmtDuration } from "@/lib/format.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { fmtMb, groupProcs, stopAllLabel } from "@/lib/machine.ts";

const MS_PER_SEC = 1000;

function Row({ p, onStop, busy }: { p: ProcRow; onStop?: (p: ProcRow) => void; busy: boolean }) {
  const label = p.managerId ? <a href={`#/managers/${encodeURIComponent(p.managerId)}`} className="underline-offset-2 hover:underline">{p.label}</a> : p.label;
  return (
    <li className="flex items-center gap-3 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-xs" title={p.label}>{label}</span>
        <span className="block text-xs text-muted-foreground">pid {p.pid} · {fmtMb(p.rssMb)} · {p.cpu.toFixed(1)}% CPU · up {fmtDuration(p.ageSec * MS_PER_SEC)}{p.why ? ` · ${p.why}` : ""}</span>
      </span>
      {onStop && <Button size="xs" variant="outline" disabled={busy} onClick={() => onStop(p)} className={TAP} aria-label={`Stop ${p.label}`}>Stop</Button>}
    </li>
  );
}

function Group({ title, hint, icon, rows, action, onStop, busy }: { title: string; hint?: string; icon?: ReactNode; rows: ProcRow[]; action?: ReactNode; onStop?: (p: ProcRow) => void; busy: boolean }) {
  if (!rows.length) return null;
  return (
    <section className="flex flex-col gap-1" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">{icon}{title}<span className="text-xs font-normal text-muted-foreground">{hint}</span></h3>
        {action}
      </div>
      <ul className="flex flex-col divide-y">{rows.map((p) => <Row key={p.pid} p={p} onStop={onStop} busy={busy} />)}</ul>
    </section>
  );
}

interface Props { procs: ProcRow[]; /** Privacy mode: the server sent no processes on purpose. */ hidden?: boolean; readOnly: boolean; busy: boolean; onStop: (p: ProcRow) => void; onStopAll: (rows: ProcRow[]) => void }

/** Process groups: claude-manager, Managers, Your sessions (locked), Leftovers (Stop), Zombies. Hook-free. */
export function ProcessesPanel({ procs, hidden, readOnly, busy, onStop, onStopAll }: Props) {
  if (hidden) return <Panel title="Processes"><p className="text-sm text-muted-foreground">{PRIVACY_HIDDEN}</p></Panel>;
  const g = groupProcs(procs);
  const Lock = UI_ICON.lock;
  return (
    <Panel title="Processes" count={procs.length}>
      {!procs.length && <p className="text-sm text-muted-foreground">No Claude Code or claude-manager processes are running. Start a session and it shows here.</p>}
      <Group title="claude-manager" hint=" · host, dashboards, MCP" rows={g.cm} busy={busy} />
      <Group title="Managers" rows={g.managers} busy={busy} />
      <Group title="Your sessions" hint=" · never stopped here" icon={<Lock aria-hidden className="size-3.5 text-muted-foreground" />} rows={g.sessions} busy={busy} />
      <Group
        title="Leftovers" rows={g.leftovers} busy={busy} onStop={readOnly ? undefined : onStop}
        action={!readOnly && g.leftovers.length > 0 ? <Button size="xs" variant="outline" disabled={busy} onClick={() => onStopAll(g.leftovers)} className={TAP}>{stopAllLabel(g.leftovers)}</Button> : undefined}
      />
      <Group title="Zombies" hint=" · already exited; their parent must reap them" rows={g.zombies} busy={busy} />
    </Panel>
  );
}
