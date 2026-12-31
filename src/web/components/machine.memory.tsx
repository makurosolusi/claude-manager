// The Memory section of the Machine page: one bar over the whole RAM, then who uses it (docs/plans/smart-machine-page.md).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppWindow, Bot, ChevronRight, CircleDashed, Cpu, LayoutDashboard, MemoryStick, SquareTerminal, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ManagersList } from "../../server/managers.types.ts";
import type { AppRow, ProcRow } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { byManager, ManagerFace, ProcessesPanel } from "@/components/machine.processes.tsx";
import { LegendDot, SHARE_COLORS, ShareBar, ShareHighlightProvider, useShareHighlight, type SharePart } from "@/components/machine.share.bar.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Skeleton, SkeletonBar } from "@/components/ui/skeleton.tsx";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { fmtDuration, fmtFixed } from "@/lib/format.ts";
import { useAppClose } from "@/lib/machine.app.close.ts";
import { memoryShares, type MachineFacts, type Share } from "@/lib/machine.judge.ts";
import { MEMORY_SAY } from "@/lib/machine.memory.words.ts";
import { SMART_SAY } from "@/lib/machine.smart.words.ts";
import { fmtBytes, fmtMb, pctOf } from "@/lib/machine.ts";
import { groupProcs } from "@/lib/machine.text.ts";
import { MACHINE_SAY } from "@/lib/machine.words.ts";
import { privacyHidden } from "@/lib/privacy.ts";

type ShareId = Exclude<Share["id"], "free">;
type Source = "sys" | "procs" | "apps";

// Grey is for the system only; the role hues keep sessions and apps apart from it and from each other.
const COLOR: Record<ShareId, string> = { managers: SHARE_COLORS[0], self: SHARE_COLORS[1], sessions: "var(--role-2)", apps: "var(--role-1)", system: SHARE_COLORS[3] };
const ICON: Record<Share["id"], LucideIcon> = { managers: Bot, self: LayoutDashboard, sessions: SquareTerminal, apps: AppWindow, system: Cpu, free: CircleDashed };
const MS_PER_MIN = 60_000;
const MB = 1024 ** 2;

const Note = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;
const total = (rows: readonly ProcRow[], of: (p: ProcRow) => number) => rows.reduce((s, p) => s + of(p), 0);
const pctText = (pct: number) => (pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`);

function Failed({ what, error, retry }: { what: string; error: string; retry: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {MEMORY_SAY().failed(what, error)}
      <Button size="xs" variant="outline" onClick={retry} className={TAP}>{MEMORY_SAY().retry}</Button>
    </p>
  );
}

/** A plain line: a name, what it is doing, and how much it holds. */
function Line({ name, sub, value, children }: { name: ReactNode; sub?: ReactNode; value: string; children?: ReactNode }) {
  return (
    <li className="flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
      <span className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="truncate text-sm">{name}</span>
        {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
      </span>
      <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">{value}</span>
      {children}
    </li>
  );
}

function Managers({ rows }: { rows: ProcRow[] }) {
  const list = useApi<ManagersList>(rows.length ? "/api/managers" : null);
  const t = MEMORY_SAY();
  const now = Date.now();
  const groups = byManager(rows).map(([id, procs]) => ({ id, rss: total(procs, (p) => p.rssMb), cpu: total(procs, (p) => p.cpu) })).sort((a, b) => b.rss - a.rss);
  return (
    <ul className="flex flex-col gap-1">
      {groups.map(({ id, rss, cpu }) => (
        <Line key={id ?? "none"} value={`${fmtMb(rss)} · ${t.cpu(fmtFixed(cpu))}`}
          name={id ? <ManagerFace id={id} m={list.data?.managers.find((m) => m.id === id)} now={now} /> : MACHINE_SAY().noManager} />
      ))}
    </ul>
  );
}

/** Processes under one name, biggest first; no pids here. */
function Named({ rows }: { rows: ProcRow[] }) {
  const t = MEMORY_SAY();
  if (!rows.length) return <Note>{t.noOwn}</Note>;
  const by = new Map<string, ProcRow[]>();
  for (const p of rows) by.set(p.label, [...(by.get(p.label) ?? []), p]);
  const named = [...by].map(([label, procs]) => ({ label, n: procs.length, rss: total(procs, (p) => p.rssMb) })).sort((a, b) => b.rss - a.rss);
  return <ul className="flex flex-col gap-1">{named.map((r) => <Line key={r.label} name={r.label} sub={r.n > 1 ? t.times(r.n) : undefined} value={fmtMb(r.rss)} />)}</ul>;
}

function Apps({ apps, readOnly, busy, close }: { apps: AppRow[]; readOnly: boolean; busy: boolean; close: ReturnType<typeof useAppClose> }) {
  const t = MEMORY_SAY();
  const say = MACHINE_SAY();
  if (!apps.length) return <Note>{t.noApps}</Note>;
  const off = busy || close.busy;
  return (
    <ul className="flex flex-col gap-1">
      {apps.map((a) => {
        const ignored = close.ignored.has(a.asn);
        const idle = a.idleMin === null ? say.notTracked : a.idleMin < 1 ? t.inUseNow : t.idle(fmtDuration(a.idleMin * MS_PER_MIN));
        return (
          <Line key={a.asn} value={fmtBytes(a.memBytes)} sub={idle} name={<span title={a.name}>{a.name}{ignored && <> <ToneBadge tone="danger" icon={TriangleAlert}>{say.didntQuit}</ToneBadge></>}</span>}>
            {!readOnly && (
              <span className="flex shrink-0 flex-wrap justify-end gap-2">
                <Button size="xs" variant="outline" disabled={off} onClick={() => close.show(a)} className={TAP} aria-label={say.showName(a.name)}>{say.show}</Button>
                <Button size="xs" variant="outline" disabled={off} onClick={() => close.askClose(a)} className={TAP} aria-label={t.closeName(a.name)}>{SMART_SAY().close}</Button>
                {ignored && <Button size="xs" variant="outline" disabled={off} onClick={() => close.askForce(a)} className={TAP} aria-label={say.forceName(a.name)}>{say.forceQuit}</Button>}
              </span>
            )}
          </Line>
        );
      })}
    </ul>
  );
}

/** The parts nobody can close: the protected apps by name, and whatever is left of the share. */
function systemParts(apps: AppRow[], bytes: number): { name: string; bytes: number }[] {
  const parts = apps.filter((a) => a.protected).map((a) => ({ name: a.name, bytes: a.memBytes })).sort((a, b) => b.bytes - a.bytes);
  if (!parts.length) return [];
  const rest = bytes - parts.reduce((s, p) => s + p.bytes, 0);
  return rest >= MB ? [...parts, { name: MEMORY_SAY().everythingElse, bytes: rest }] : parts;
}

function System({ parts }: { parts: { name: string; bytes: number }[] }) {
  return (
    <div className="flex flex-col gap-2">
      <Note>{MEMORY_SAY().systemWhy}</Note>
      {parts.length > 0 && (
        <ul className="grid grid-cols-1 gap-x-6 text-xs @sm:grid-cols-2">
          {parts.map((p) => (
            <li key={p.name} className="flex min-w-0 justify-between gap-3 py-1">
              <span className="truncate" title={p.name}>{p.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{fmtBytes(p.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The dot is the bar's legend, the icon says who it is. */
function Swatch({ id }: { id: Share["id"] }) {
  const Icon = ICON[id];
  return (
    <>
      {id === "free" ? <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-foreground/20" /> : <LegendDot color={COLOR[id]} />}
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </>
  );
}

/** The name and its figures: side by side when there is room, the figures on a second line on a phone. */
function ShareLine({ name, meta, share }: { name: string; meta?: string; share: Share | undefined }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col @md:flex-row @md:items-center @md:gap-2">
      <span className="flex min-w-0 flex-col @md:flex-1">
        <span className="text-sm font-medium break-words">{name}</span>
        {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
      </span>
      <span className="flex shrink-0 items-baseline gap-2">
        <span className="text-sm tabular-nums">{fmtBytes(share?.bytes ?? 0)}</span>
        <span className="text-xs tabular-nums text-muted-foreground @md:w-10 @md:text-right">{pctText(share?.pct ?? 0)}</span>
      </span>
    </span>
  );
}

function ShareRow({ id, name, meta, share, open, onToggle, children }: { id: ShareId; name: string; meta?: string; share: Share | undefined; open: boolean; onToggle: () => void; children: ReactNode }) {
  const { active, props } = useShareHighlight(id);
  const body = `machine-memory-${id}-list`;
  return (
    <li data-row={id}>
      <button type="button" id={`machine-memory-${id}`} aria-expanded={open} aria-controls={body} onClick={onToggle} {...props}
        className={cn("flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left focus-ring-inset hover:bg-muted/50", active && "bg-muted/50")}>
        <Swatch id={id} />
        <ShareLine name={name} meta={meta} share={share} />
        <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
      </button>
      {open && <div id={body} className="pb-2 pl-5">{children}</div>}
    </li>
  );
}

export interface MemorySectionProps {
  facts: MachineFacts;
  readOnly: boolean;
  busy: boolean;
  onStop: (p: ProcRow) => void;
  onStopAll: (rows: ProcRow[]) => void;
  onStopProcess?: (p: ProcRow) => void;
  onAppsChanged?: () => void;
  /** A share (or the process table) a link wants open. */
  open?: Share["id"] | "processes";
  /** A source that could not be read; without it a null fact counts as still loading. */
  failed?: Partial<Record<Source, { error: string; retry: () => void }>>;
  /** Privacy mode sent no processes on purpose. */
  procsHidden?: boolean;
  /** False where there is no process list (Windows). */
  procsSupported?: boolean;
  /** The page's close flow, shared with its suggestions; it then shows the dialog and the outcome. */
  close?: ReturnType<typeof useAppClose>;
}

export function MemorySection({ facts, readOnly, busy, onStop, onStopAll, onStopProcess, onAppsChanged, open, failed, procsHidden, procsSupported, close: shared }: MemorySectionProps) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(open ? ["managers", open] : ["managers"]));
  const all = useRef<HTMLDivElement>(null);
  const local = useAppClose(onAppsChanged);
  const close = shared ?? local;
  useEffect(() => {
    if (!open) return;
    setOpened((s) => new Set(s).add(open));
    const fold = open === "processes" ? all.current?.querySelector("details") : null;
    if (fold) fold.open = true;
  }, [open]);

  const t = MEMORY_SAY();
  const say = MACHINE_SAY();
  const { sys, procs, apps } = facts;
  const title = say.memory;
  const frame = (children: ReactNode) => <div id="machine-memory" className="@container min-w-0 scroll-mt-4"><Panel icon={MemoryStick} title={title}>{children}</Panel></div>;

  if (!sys) {
    if (failed?.sys) return frame(<Failed what={say.what.system} {...failed.sys} />);
    return frame(<><SkeletonBar className="h-3.5 w-full rounded-full" /><Skeleton label={t.reading} className="gap-6 px-0" /></>);
  }

  const windows = sys.platform === "other";
  const supported = procsSupported ?? !windows;
  const hidden = procsHidden ?? apps?.privacy === true;
  const split = memoryShares(facts);
  const table = procs && supported && (
    <div ref={all}>
      <Fold title={t.allProcesses(procs.length)} className="-mx-gutter bg-foreground/[0.04]">
        <div className="px-gutter py-2">
          <ProcessesPanel bare procs={procs} hidden={hidden} readOnly={readOnly} busy={busy} onStop={onStop} onStopAll={onStopAll} onStopProcess={onStopProcess} />
        </div>
      </Fold>
    </div>
  );
  const procsFailed = failed?.procs && <Failed what={say.what.processes} {...failed.procs} />;
  const appsFailed = failed?.apps ? <Failed what={say.what.apps} {...failed.apps} /> : apps?.error ? <Note>{apps.error}</Note> : null;
  if (!split) return frame(<><Failed what={say.what.system} error={SMART_SAY().unread.memory} retry={failed?.sys?.retry ?? (() => location.reload())} />{procsFailed}{table}</>);

  const free = split.shares.find((s) => s.id === "free")!;
  const used = sys.mem.totalBytes - free.bytes;
  const headline = <p className="text-sm font-medium tabular-nums">{t.inUse(fmtBytes(used), fmtBytes(sys.mem.totalBytes))}</p>;
  // Without a list of who, one segment says how much is taken and nothing is guessed.
  if (hidden || !supported) {
    const pct = pctOf(used, sys.mem.totalBytes);
    return frame(<>
      {headline}
      <ShareBar label={t.barLabel} parts={[{ id: "used", label: t.used, pct, color: SHARE_COLORS[0], text: `${fmtBytes(used)} · ${pct}%` }]} />
      <Note>{hidden ? privacyHidden() : t.noList}</Note>
    </>);
  }

  const shares = new Map(split.shares.map((s) => [s.id, s]));
  const appsRead = apps?.supported && !apps.error ? apps : null;
  const g = groupProcs(procs ?? []);
  const detached = g.leftovers.filter((p) => p.cls === "claude-detached");
  const own: Record<"self" | "sessions", ProcRow[]> = { self: [...g.cm, ...g.leftovers.filter((p) => p.cls !== "claude-detached")], sessions: [...g.sessions, ...detached] };
  const system = systemParts(appsRead?.apps ?? [], shares.get("system")?.bytes ?? 0);
  const rows: { id: ShareId; meta?: string; body: ReactNode }[] = [];
  if (procs) {
    if (shares.get("managers")?.bytes) rows.push({ id: "managers", body: <Managers rows={g.managers} /> });
    for (const id of ["self", "sessions"] as const) if (own[id].length) rows.push({ id, body: <Named rows={own[id]} /> });
  }
  if (appsRead) {
    const mine = appsRead.apps.filter((a) => !a.protected).sort((a, b) => b.memBytes - a.memBytes);
    rows.push({ id: "apps", body: (
      <>
        {(appsRead.activitySince === null || appsRead.metric === "rss") && <p className="text-xs text-muted-foreground">{appsRead.activitySince === null && say.watching}{appsRead.metric === "rss" && say.readHigh}</p>}
        <Apps apps={mine} readOnly={readOnly} busy={busy} close={close} />
      </>
    ) });
  }
  if (shares.has("system")) rows.push({ id: "system", meta: system.length ? t.parts(system.length) : undefined, body: <System parts={system} /> });

  const parts: SharePart[] = split.shares.filter((s) => s.id !== "free" && s.bytes > 0).map((s) => ({ id: s.id, label: s.label, pct: s.pct, color: COLOR[s.id as ShareId], text: `${fmtBytes(s.bytes)} · ${pctText(s.pct)}` }));
  const reclaim = split.reclaimBytes;
  const after = [...parts].reverse().find((p) => p.id !== "system")?.id;
  const toggle = (id: string) => setOpened((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });
  const pick = (id: string) => {
    setOpened((s) => new Set(s).add(id));
    document.getElementById(`machine-memory-${id}`)?.focus();
  };
  const loading = (procs === null && !failed?.procs) || (apps === null && !failed?.apps);

  return frame(
    <ShareHighlightProvider>
      {headline}
      <ShareBar label={t.barLabel} parts={parts} onPick={pick} striped={reclaim > 0 ? { pct: (reclaim / sys.mem.totalBytes) * 100, label: t.striped(fmtBytes(reclaim)), after } : undefined} />
      {!shared && close.notice && <NoticeBar tone={close.notice.tone} onClose={close.dismissNotice}>{close.notice.text}</NoticeBar>}
      {procsFailed}
      {appsFailed}
      {loading && <p role="status" className="text-xs text-muted-foreground">{t.reading}</p>}
      {apps && !apps.supported && <Note>{t.appsUnsupported}</Note>}
      <ul className="flex flex-col gap-1">
        {rows.map((r) => (
          <ShareRow key={r.id} id={r.id} name={shares.get(r.id)?.label ?? SMART_SAY().share[r.id]} meta={r.meta} share={shares.get(r.id)} open={opened.has(r.id)} onToggle={() => toggle(r.id)}>{r.body}</ShareRow>
        ))}
        <li data-row="free" className="flex min-h-11 items-center gap-2 px-1">
          <Swatch id="free" />
          <ShareLine name={free.label} share={free} />
          <span aria-hidden className="size-4 shrink-0" />
        </li>
      </ul>
      {table}
      {!shared && <ConfirmDialog {...close.dialog} />}
    </ShareHighlightProvider>,
  );
}
