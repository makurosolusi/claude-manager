import { useState, type ReactNode } from "react";
import { Activity, ArrowDown, MonitorX, type LucideIcon } from "lucide-react";
import type { ManagersList, ManagerRow } from "../../server/managers.types.ts";
import type { ProcRow } from "../../server/machine.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { managerPersona, presenceOf } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { privacyHidden }from "@/lib/privacy.ts";
import { fmtDuration, fmtFixed } from "@/lib/format.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { offered } from "@/lib/machine.judge.ts";
import { fmtMb } from "@/lib/machine.ts";
import { groupProcs, stopAllLabel } from "@/lib/machine.text.ts";
import { MACHINE_SAY } from "@/lib/machine.words.ts";
import { baseName } from "@/lib/palette.sources.ts";
import { managerStatus } from "@/lib/managers.status.ts";

const MS_PER_SEC = 1000;
const FOCUS = "focus-ring-inset";
/** Sortable columns: the value sorted on (largest first). */
const SORTS = { cpu: (p: ProcRow) => p.cpu, mem: (p: ProcRow) => p.rssMb, age: (p: ProcRow) => p.ageSec } as const;
export type ProcSort = keyof typeof SORTS;
const sortLabel = (id: ProcSort) => ({ cpu: MACHINE_SAY().cpu, mem: MACHINE_SAY().memory, age: MACHINE_SAY().uptime })[id];

/** Rows largest first by `sort`; null keeps the scan order. */
export const sortProcs = (rows: readonly ProcRow[], sort: ProcSort | null): ProcRow[] => (sort ? [...rows].sort((a, b) => SORTS[sort](b) - SORTS[sort](a)) : [...rows]);

/** Manager processes per manager id, in first-seen order; processes without one come last under null. */
export function byManager(rows: readonly ProcRow[]): [string | null, ProcRow[]][] {
  const out = new Map<string | null, ProcRow[]>();
  for (const p of rows) out.set(p.managerId, [...(out.get(p.managerId) ?? []), p]);
  return [...out.entries()].sort((a, b) => Number(a[0] === null) - Number(b[0] === null));
}

const Metric = ({ children }: { children: ReactNode }) => <td className="px-2 py-1.5 text-right text-xs tabular-nums text-muted-foreground max-sm:hidden">{children}</td>;

/** A process: a table row from `sm` up; on a phone the name takes a full line, the numbers sit under it and the action ends the block. */
function Row({ p, onStop, stopLabel, busy, indent }: { p: ProcRow; onStop?: (p: ProcRow) => void; stopLabel?: string; busy: boolean; indent?: boolean }) {
  const t = MACHINE_SAY();
  const up = fmtDuration(p.ageSec * MS_PER_SEC);
  return (
    <tr className="align-middle hover:bg-muted/50 max-sm:block">
      <td className={cn("min-w-0 py-1.5 pr-2 max-sm:block", indent && "pl-10 max-sm:pl-4")}>
        <span className="block truncate font-mono text-xs" title={p.label}>{p.label}</span>
        <span className="block text-xs text-muted-foreground">
          <span className="font-mono text-fg-subtle">pid {p.pid}</span>
          {p.why ? ` · ${p.why}` : ""}
        </span>
        <span className="block text-xs tabular-nums text-muted-foreground sm:hidden">{t.cpu} {fmtFixed(p.cpu)}% · {fmtMb(p.rssMb)} · {t.up(up)}</span>
      </td>
      <Metric>{fmtFixed(p.cpu)}%</Metric>
      <Metric>{fmtMb(p.rssMb)}</Metric>
      <Metric>{up}</Metric>
      <td className="py-1.5 pl-2 text-right max-sm:block max-sm:empty:hidden">
        {onStop && <Button size="xs" variant="outline" disabled={busy} onClick={() => onStop(p)} className={TAP} aria-label={`${stopLabel ?? t.stop}: ${p.label}`}>{stopLabel ?? t.stop}</Button>}
      </td>
    </tr>
  );
}

interface GroupProps { title: string; hint?: string; icon?: ReactNode; rows: ProcRow[]; action?: ReactNode; onStop?: (p: ProcRow) => void; stopLabel?: string; busy: boolean; sort: ProcSort | null }

function GroupHead({ title, hint, icon, action }: Pick<GroupProps, "title" | "hint" | "icon" | "action">) {
  return (
    <tr className="max-sm:block">
      <th scope="colgroup" colSpan={5} className="pt-4 pb-1 text-left font-normal max-sm:block">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium">{icon}{title}{hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}</span>
          {action}
        </span>
      </th>
    </tr>
  );
}

function Group({ rows, sort, onStop, stopLabel, busy, ...head }: GroupProps) {
  if (!rows.length) return null;
  return (
    <tbody className="max-sm:block">
      <GroupHead {...head} />
      {sortProcs(rows, sort).map((p) => <Row key={p.pid} p={p} onStop={onStop} stopLabel={stopLabel} busy={busy} />)}
    </tbody>
  );
}

/** A manager as face, call name and project, linked to its page. */
export function ManagerFace({ id, m, now }: { id: string; m: ManagerRow | undefined; now: number }) {
  const who = managerPersona(m?.agent ?? "manager");
  const project = m ? baseName(m.cwd) : undefined;
  return <BotIdentity name={m?.agent ?? "manager"} manager animal={m?.animal} size="md" label={m ? callNameOf(m, who.nickname) : undefined} presence={m ? presenceOf(managerStatus(m, now).key) : undefined}
    line={[m?.name ?? who.title, project].filter(Boolean).join(" · ")} href={`#/managers/${encodeURIComponent(id)}`} />;
}

/** "Which bots are running": each manager as face, nickname and project, with its processes indented under it. */
function ManagerGroups({ rows, sort, busy }: { rows: ProcRow[]; sort: ProcSort | null; busy: boolean }) {
  const list = useApi<ManagersList>(rows.length ? "/api/managers" : null);
  if (!rows.length) return null;
  const t = MACHINE_SAY();
  const byId = new Map<string, ManagerRow>((list.data?.managers ?? []).map((m) => [m.id, m]));
  const now = Date.now();
  return (
    <tbody className="max-sm:block">
      <GroupHead title={t.managers} hint={t.managersHint} />
      {byManager(rows).map(([id, procs]) => {
        return [
          <tr key={`h-${id ?? "none"}`} className="hover:bg-muted/50 max-sm:block">
            <td colSpan={5} className="py-2 max-sm:block">
              {id
                ? <ManagerFace id={id} m={byId.get(id)} now={now} />
                : <span className="text-xs text-muted-foreground">{t.noManager}</span>}
            </td>
          </tr>,
          ...sortProcs(procs, sort).map((p) => <Row key={p.pid} p={p} busy={busy} indent={id !== null} />),
        ];
      })}
    </tbody>
  );
}

function SortHead({ id, sort, onSort }: { id: ProcSort; sort: ProcSort | null; onSort: (s: ProcSort | null) => void }) {
  const on = sort === id;
  return (
    <th scope="col" aria-sort={on ? "descending" : "none"} className="w-18 px-2 pb-1 text-right font-normal">
      <button type="button" onClick={() => onSort(on ? null : id)} className={cn("inline-flex items-center gap-1 rounded-sm text-xs hover:text-foreground", on ? "text-foreground" : "text-muted-foreground", FOCUS)}>
        {sortLabel(id)}{on && <ArrowDown aria-hidden className="size-3" />}
      </button>
    </th>
  );
}

interface Props {
  procs: ProcRow[];
  /** Privacy mode: the server sent no processes on purpose. */
  hidden?: boolean;
  /** False on platforms without a process list (Windows). */
  supported?: boolean;
  readOnly: boolean;
  busy: boolean;
  onStop: (p: ProcRow) => void;
  onStopAll: (rows: ProcRow[]) => void;
  /** Stop process on one of your sessions: the page reads its command line and asks first. */
  onStopProcess?: (p: ProcRow) => void;
  /** Without its own card, for use inside another section. */
  bare?: boolean;
}

const Bare = ({ children }: { icon?: LucideIcon; title: string; count?: number; children: ReactNode }) =><div className="flex min-w-0 flex-col gap-3">{children}</div>;

/** Process table: claude-manager, Managers (face per manager, workers indented), your sessions (protected), Leftovers (Stop), Zombies; CPU, memory and uptime sort. */
export function ProcessesPanel({ procs, hidden, supported = true, readOnly, busy, onStop, onStopAll, onStopProcess, bare }: Props) {
  const [sort, setSort] = useState<ProcSort | null>(null);
  const t = MACHINE_SAY();
  const Frame = bare ? Bare : Panel;
  if (hidden) return <Frame icon={Activity} title={t.processes}><p className="text-sm text-muted-foreground">{privacyHidden()}</p></Frame>;
  if (!supported) return <Frame icon={Activity} title={t.processes}><EmptyState size="compact" icon={MonitorX} title={t.winTitle} line={t.winLine} /></Frame>;
  const g = groupProcs(procs);
  const all = offered(g.leftovers);
  const Lock = UI_ICON.lock;
  return (
    <Frame icon={Activity} title={t.processes} count={procs.length}>
      {!procs.length && <EmptyState size="compact" icon={UI_ICON.time} title={t.nothing} line={t.nothingLine} />}
      {procs.length > 0 && (
        <table className="w-full table-fixed border-collapse text-sm max-sm:block">
          <caption className="sr-only">{t.caption}</caption>
          <thead className="max-sm:hidden">
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="pb-1 text-left font-normal">{t.process}</th>
              {(Object.keys(SORTS) as ProcSort[]).map((id) => <SortHead key={id} id={id} sort={sort} onSort={setSort} />)}
              <th scope="col" className="w-32 pb-1"><span className="sr-only">{t.action}</span></th>
            </tr>
          </thead>
          <Group title="claude-manager" hint={t.cmHint} rows={g.cm} busy={busy} sort={sort} />
          <ManagerGroups rows={g.managers} sort={sort} busy={busy} />
          <Group title={t.sessions} hint={t.sessionsHint} icon={<span title={t.sessionsWhy}><Lock aria-hidden className="size-3.5 text-muted-foreground" /></span>} rows={g.sessions} busy={busy} sort={sort}
            onStop={readOnly ? undefined : onStopProcess} stopLabel={t.stopProcess} />
          <Group
            title={t.leftovers} rows={g.leftovers} busy={busy} sort={sort} onStop={readOnly ? undefined : onStop}
            action={!readOnly && all.length > 0 ? <Button size="xs" variant="outline" disabled={busy} onClick={() => onStopAll(all)} className={TAP}>{stopAllLabel(all)}</Button> : undefined}
          />
          <Group title={t.zombies} hint={t.zombiesHint} rows={g.zombies} busy={busy} sort={sort} />
        </table>
      )}
    </Frame>
  );
}
