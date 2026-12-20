import type { DragEvent, ReactNode } from "react";
import { ChevronRight, CircleCheck, GripVertical } from "lucide-react";
import type { ShellInfo } from "../../host/shells.types.ts";
import { ExpandButton } from "@/components/dock.expand.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { ShellChip } from "@/components/shell.chip.tsx";
import { EndedShellRow } from "@/components/shell.ended.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { WorkerChip } from "@/components/workspace.activity.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { leftTone } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtModel, fmtUsd } from "@/lib/format.ts";
import { FAMILY_LABEL, modelFamily } from "@/lib/model.tier.ts";
import { rerouteNote } from "@/lib/reroute.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
import { contextLeft } from "@/lib/workspace.team.ts";
import type { ActiveBot, Mood } from "@/lib/workspace.turn.ts";

/** DOM id of a dock card (the status line scrolls to and focuses `running`). */
export const dockCardDomId = (id: DockCardId) => `dock-${id}`;

/** What a card needs to be moved: drag events of its handle and slot, and the keyboard step. */
export interface CardReorder {
  over: boolean;
  onMove: (delta: -1 | 1) => void;
  onDragStart: (e: DragEvent) => void; onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void;
}

/** The grip of a card: drag it, or focus it and press ↑/↓ (Alt not needed) to move the card. */
function ReorderHandle({ title, r }: { title: string; r: CardReorder }) {
  return (
    <button type="button" draggable aria-label={`Move ${title} widget. Drag, or press Up or Down arrow`} title="Drag to reorder"
      onDragStart={r.onDragStart} onDragEnd={r.onDragEnd}
      onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); r.onMove(e.key === "ArrowUp" ? -1 : 1); } }}
      className={cn("inline-flex size-7 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent max-sm:size-11", FOCUS)}>
      <GripVertical aria-hidden className="size-3.5" />
    </button>
  );
}

/** One collapsible dock card: a `<details>` whose title row shows a one-line summary while closed; the open state is the owner's, remembered. */
export function DockCard({ id, title, meta, collapsed, onToggle, onExpand, actions, flush = false, reorder, children }: {
  id: DockCardId; title: string; meta?: string; collapsed: boolean; onToggle: (id: DockCardId, open: boolean) => void;
  /** Reorder by drag (the handle) or keyboard (↑/↓ on the handle); absent: no handle. */ reorder?: CardReorder;
  /** Enlarges the card into the expanded layer (the header's Expand button). */ onExpand?: () => void;
  /** Extra header controls beside Expand (Files: List / Grid). */ actions?: ReactNode;
  /** No body padding (the body brings its own). */ flush?: boolean; children: ReactNode;
}) {
  return (
    // The header controls sit beside the details, not in it: a button inside the summary would also toggle the card, and a closed
    // details hides everything but its summary. The summary keeps room for them.
    <div className={cn("relative", reorder?.over && "rounded-lg ring-2 ring-primary/60")} onDragOver={reorder?.onDragOver} onDrop={reorder?.onDrop}>
    <details id={dockCardDomId(id)} open={!collapsed} onToggle={(e) => { if (e.currentTarget.open === collapsed) onToggle(id, e.currentTarget.open); }} className="group/card rounded-lg border bg-card">
      <summary className={cn("flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg pl-3 hover:bg-accent/50 motion-safe:transition-colors max-sm:min-h-11 [&::-webkit-details-marker]:hidden", actions ? "pr-24 max-sm:pr-36" : "pr-11 max-sm:pr-14", reorder && "pr-[4.5rem] max-sm:pr-24", FOCUS)}>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open/card:rotate-90 motion-safe:transition-transform" />
        <span className="text-sm font-medium">{title}</span>
        {meta && <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground group-open/card:hidden">{meta}</span>}
      </summary>
      <div className={cn("flex flex-col gap-2 border-t", !flush && "p-3")}>{children}</div>
    </details>
    {(onExpand || actions || reorder) && (
      <div className="absolute top-1.5 right-2 flex items-center gap-1.5 max-sm:top-0">
        {actions}
        {reorder && <ReorderHandle title={title} r={reorder} />}
        {onExpand && <ExpandButton id={id} title={title} onClick={onExpand} />}
      </div>
    )}
    </div>
  );
}

/** What the Running card shows. */
export interface RunData {
  speaker: Speaker; live: boolean; mood: Mood; label: string; bots: ActiveBot[];
  shells: readonly ShellRun[]; shellInfos: readonly ShellInfo[];
  /** Commands the host found finished without an end event, and what Dismiss needs. */
  ended?: readonly ShellInfo[]; managerId?: string; readOnly?: boolean;
  onOpenShell?: (taskId: string) => void; onOpenWorker?: (taskId: string) => void;
}

/** The manager's line in plain words: "Max is planning", "Max is waiting on 2 bots"; not live: "Max is not working right now". */
const managerLine = (r: Pick<RunData, "speaker" | "live" | "label">) =>
  `${speakerName(r.speaker)} is ${r.live ? r.label.replace(/…$/, "").replace(/^./, (c) => c.toLowerCase()) : "not working right now"}`;

/** The one-line summary of the Running card while it is closed: "Max is planning · 2 running"; with nothing running only "Max is free". */
export const runMeta = (r: Pick<RunData, "speaker" | "live" | "label" | "bots" | "shells">) => {
  const n = r.bots.length + r.shells.length;
  const line = r.live ? managerLine(r) : `${speakerName(r.speaker)} is free`;
  return n ? `${line} · ${n} running` : line;
};

/** One row of the Running list, in the order shown: background commands, finished commands, then bots. */
type RunRow = { shell: ShellRun } | { ended: ShellInfo } | { bot: ActiveBot };

/** Running: the manager's line, then its background commands and working bots (5 at a time), each one a button that opens its drawer. */
export function RunningBody({ run: r, panel = false }: { run: RunData; panel?: boolean }) {
  const rows: RunRow[] = [
    ...r.shells.map((shell) => ({ shell })),
    ...(r.managerId ? (r.ended ?? []).map((ended) => ({ ended })) : []),
    ...r.bots.map((bot) => ({ bot })),
  ];
  const { visible, left, more } = useShowMore(rows, { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  const shells = visible.flatMap((v) => ("shell" in v ? [v.shell] : []));
  const ended = visible.flatMap((v) => ("ended" in v ? [v.ended] : []));
  const bots = visible.flatMap((v) => ("bot" in v ? [v.bot] : []));
  return (
    <>
      {/* px-1: the face's mood ring is drawn outside its box and must not spill past the card's edge. */}
      <p className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-sm">
        <SpeakerFace speaker={r.speaker} size={22} mood={r.live ? r.mood : undefined} />
        <span className="min-w-0 flex-1 break-words">{managerLine(r)}</span>
        {r.live && <LiveDot label="Working" />}
      </p>
      {shells.length > 0 && (
        <ul aria-label="Background commands" className="flex flex-col gap-2">
          {shells.map((s) => <li key={s.taskId}><ShellChip shell={s} info={r.shellInfos.find((i) => i.taskId === s.taskId)} onOpen={r.onOpenShell} layout="row" /></li>)}
        </ul>
      )}
      {ended.length > 0 && (
        <ul aria-label="Finished commands" className="flex flex-col gap-2">
          {ended.map((i) => <li key={i.taskId}><EndedShellRow info={i} managerId={r.managerId!} readOnly={r.readOnly === true} onOpen={r.onOpenShell} /></li>)}
        </ul>
      )}
      {bots.length > 0 && (
        <ul aria-label="Bots working" className="flex flex-col gap-2">
          {bots.map((b) => <li key={b.taskId} className="min-w-0"><WorkerChip bot={b} onOpenWorker={r.onOpenWorker} layout="row" /></li>)}
        </ul>
      )}
      <ShowMore left={left} onMore={more} />
      {r.bots.length + r.shells.length + (r.ended?.length ?? 0) === 0 && (
        <EmptyState size="compact" icon={CircleCheck} title="Nothing else is running" line="Bots and background commands show here while they work." className="py-3" />
      )}
    </>
  );
}

/** What the Cost row measures: the CLI's running `total_cost_usd` for this chat's Claude process, priced from tokens (not a bill). */
const COST_TIP = "Estimated from token prices: the total for this chat since its Claude process started, workers included. Not your bill.";

/** "claude-opus-4-7-20260101" → "Opus 4.7"; a model outside the known families keeps its short id. */
export function modelName(model: string | undefined): string {
  const family = model ? modelFamily(model) : "other";
  if (!model || family === "other") return fmtModel(model);
  const version = fmtModel(model).match(/(\d+)-(\d+)\s*$|(\d+)\s*$/);
  return [FAMILY_LABEL[family], version ? (version[3] ?? `${version[1]}.${version[2]}`) : ""].filter(Boolean).join(" ");
}

/** True when another model answered; a bare alias ("opus", "sonnet[1m]") is met by any model of that family. */
export function isRerouted(requested: string, served: string): boolean {
  const alias = requested.toLowerCase().replace(/\[1m\]$/, "");
  if (alias === "opus" || alias === "sonnet" || alias === "haiku" || alias === "fable") return modelFamily(served) !== alias;
  return modelName(served) !== modelName(requested);
}

/** What the Session card shows. */
export interface SessionData { model?: string; /** The model asked for; differs from `model` when a backup connection answered. */ requested?: string; usedPct: number | null; costUsd: number }

/** The one-line summary of the "This chat" card while it is closed: "62% memory left · est. $0.42". */
export function sessionMeta({ usedPct, costUsd }: SessionData): string {
  const left = contextLeft(usedPct);
  return [left === null ? "" : `${left}% memory left`, costUsd > 0 ? `est. ${fmtUsd(costUsd)}` : ""].filter(Boolean).join(" · ");
}

/** What the Memory left row means. */
const MEMORY_TIP = "How much more this chat can hold before older messages are summarised";

/** This chat: the model, the memory left as a bar, and what this chat cost so far (workers included). */
export function SessionBody({ session: s }: { session: SessionData }) {
  const left = contextLeft(s.usedPct);
  const row = "flex min-w-0 items-center justify-between gap-3";
  return (
    <dl className="flex flex-col gap-3 text-sm">
      <div className={row}><dt className="shrink-0 text-xs text-muted-foreground">Model</dt><dd className="min-w-0 truncate" title={s.model && s.requested && isRerouted(s.requested, s.model) ? rerouteNote(s.requested, s.model) : undefined}>{modelName(s.model)}</dd></div>
      {left === null ? (
        <div className={row}><dt className="text-xs text-muted-foreground" title={MEMORY_TIP}>Memory left</dt><dd className="text-muted-foreground" title={MEMORY_TIP}>not reported yet</dd></div>
      ) : (
        <div className="flex flex-col gap-1">
          <div className={row}><dt className="text-xs text-muted-foreground" title={MEMORY_TIP}>Memory left</dt><dd className={cn("tabular-nums", leftTone(left))} title={MEMORY_TIP}>{left}%</dd></div>
          <div role="meter" aria-label="Memory left" aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div style={{ width: `${left}%` }} className={cn("h-full rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-500", leftTone(left))} />
          </div>
        </div>
      )}
      <div className={row}><dt className="shrink-0 text-xs text-muted-foreground" title={COST_TIP}>Cost so far (est.)</dt><dd className="tabular-nums" title={COST_TIP}>{s.costUsd > 0 ? fmtUsd(s.costUsd) : <span className="text-muted-foreground">not reported yet</span>}</dd></div>
    </dl>
  );
}
