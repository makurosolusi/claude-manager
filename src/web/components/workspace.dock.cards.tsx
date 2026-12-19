import type { DragEvent, ReactNode } from "react";
import { ChevronRight, GripVertical } from "lucide-react";
import type { Board, DebtKind, Step } from "../../board/board.types.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
import { ExpandButton } from "@/components/dock.expand.tsx";
import { ShellChip } from "@/components/shell.chip.tsx";
import { EndedShellRow } from "@/components/shell.ended.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { WorkerChip } from "@/components/workspace.activity.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { debtLine } from "@/components/work.card.debt.tsx";
import { DEBT_LABEL, StepItem } from "@/components/work.board.tsx";
import { leftTone } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtModel, fmtUsd } from "@/lib/format.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
import { contextLeft } from "@/lib/workspace.team.ts";
import type { ActiveBot, Mood } from "@/lib/workspace.turn.ts";

/** How many open tasks the Work card lists before "Open board". */
export const WORK_TOP = 3;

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

/** The one-line summary of the Running card while it is closed. */
export const runMeta = (r: Pick<RunData, "live" | "label" | "bots" | "shells">) => (r.live ? r.label : "Idle") + (r.bots.length + r.shells.length ? ` · ${r.bots.length + r.shells.length} running` : "");

/** Running: the manager's line, then its working bots and background commands, each one a button that opens its drawer. */
export function RunningBody({ run: r }: { run: RunData }) {
  const none = r.bots.length + r.shells.length + (r.ended?.length ?? 0) === 0;
  return (
    <>
      {/* px-1: the face's mood ring is drawn outside its box and must not spill past the card's edge. */}
      <p className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-sm">
        <SpeakerFace speaker={r.speaker} size={22} mood={r.live ? r.mood : undefined} />
        <span className="shrink-0 font-medium">{speakerName(r.speaker)}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{r.live ? r.label : "Idle"}</span>
      </p>
      {r.shells.length > 0 && (
        <ul aria-label="Background commands" className="flex flex-col gap-2">
          {r.shells.map((s) => <li key={s.taskId}><ShellChip shell={s} info={r.shellInfos.find((i) => i.taskId === s.taskId)} onOpen={r.onOpenShell} layout="row" /></li>)}
        </ul>
      )}
      {!!r.ended?.length && r.managerId && (
        <ul aria-label="Finished commands" className="flex flex-col gap-2">
          {r.ended.map((i) => <li key={i.taskId}><EndedShellRow info={i} managerId={r.managerId!} readOnly={r.readOnly === true} onOpen={r.onOpenShell} /></li>)}
        </ul>
      )}
      {r.bots.length > 0 && (
        <ul aria-label="Bots working" className="flex flex-col gap-2">
          {r.bots.map((b) => <li key={b.taskId} className="min-w-0"><WorkerChip bot={b} onOpenWorker={r.onOpenWorker} layout="row" /></li>)}
        </ul>
      )}
      {none && <p className="text-xs text-muted-foreground">Nothing is running.</p>}
    </>
  );
}

/** What the Cost row measures: the CLI's running `total_cost_usd` for this chat's Claude process, priced from tokens (not a bill). */
const COST_TIP = "Estimated from token prices: the total for this chat since its Claude process started, workers included. Not your bill.";

/** What the Session card shows. */
export interface SessionData { model?: string; usedPct: number | null; costUsd: number }

/** The one-line summary of the Session card while it is closed. */
export function sessionMeta({ usedPct, costUsd }: SessionData): string {
  const left = contextLeft(usedPct);
  return [left === null ? "" : `${left}% left`, costUsd > 0 ? fmtUsd(costUsd) : ""].filter(Boolean).join(" · ");
}

/** Session: the model, the context left as a bar, and what this chat cost so far (workers included). */
export function SessionBody({ session: s }: { session: SessionData }) {
  const left = contextLeft(s.usedPct);
  const row = "flex items-center justify-between gap-3";
  return (
    <dl className="flex flex-col gap-3 text-sm">
      <div className={row}><dt className="text-xs text-muted-foreground">Model</dt><dd className="truncate">{fmtModel(s.model)}</dd></div>
      {left !== null && (
        <div className="flex flex-col gap-1">
          <div className={row}><dt className="text-xs text-muted-foreground">Context</dt><dd className={cn("tabular-nums", leftTone(left))}>{left}% left</dd></div>
          <div role="meter" aria-label="Context left" aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div style={{ width: `${left}%` }} className={cn("h-full rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-500", leftTone(left))} />
          </div>
        </div>
      )}
      <div className={row}><dt className="text-xs text-muted-foreground" title={COST_TIP}>Cost (this chat, est.)</dt><dd className="tabular-nums" title={COST_TIP}>{s.costUsd > 0 ? fmtUsd(s.costUsd) : <span className="text-muted-foreground">not reported yet</span>}</dd></div>
    </dl>
  );
}

/** The Work card's numbers: open tasks by state, the first few open ones in board order, and the debt count per kind. */
export function workSummary(board: Pick<Board, "steps" | "debt">) {
  const count = (state: Step["state"]) => board.steps.filter((s) => s.state === state).length;
  // Board order, never re-sorted by state: a task changing state keeps its row (the state shows on it); only done ones leave.
  const top = board.steps.filter((s) => s.state !== "done").slice(0, WORK_TOP);
  // One chip per kind with its short label ("Not pushed", "Skipped checks 2"); the plain words of a single debt ride in its tooltip.
  const debt = new Map<DebtKind, { n: number; text: string }>();
  for (const d of board.debt) debt.set(d.kind, { n: (debt.get(d.kind)?.n ?? 0) + 1, text: d.text });
  const chips = [...debt].map(([kind, { n, text }]) => ({ kind, n, label: n > 1 ? `${DEBT_LABEL[kind]} ${n}` : DEBT_LABEL[kind], tip: n === 1 ? debtLine(text) ?? undefined : undefined }));
  return { doing: count("doing"), review: count("review"), next: count("next"), blocked: count("blocked"), top, debt: chips };
}

/** The one-line summary of the Work card while it is closed. */
export function workMeta(board: Board | null): string {
  if (!board) return "";
  const w = workSummary(board);
  return [w.doing && `${w.doing} doing`, w.review && `${w.review} in review`, w.next && `${w.next} next`, w.blocked && `${w.blocked} blocked`].filter(Boolean).join(" · ") || "No open tasks";
}

/** Work: counts, the first open tasks, debt as chips (amber only for unverified work) and a button for the full board. */
export function WorkBody({ board, onOpenBoard }: { board: Board | null; onOpenBoard: () => void }) {
  const w = board && workSummary(board);
  return (
    <>
      {!w && <p role="status" className="text-xs text-muted-foreground">No board yet.</p>}
      {w && (
        <>
          <p className="flex flex-wrap items-center gap-1">
            <ToneBadge tone="info">Doing {w.doing}</ToneBadge>{w.review > 0 && <ToneBadge tone="warning">Review {w.review}</ToneBadge>}<ToneBadge>Next {w.next}</ToneBadge><ToneBadge tone={w.blocked ? "danger" : "neutral"}>Blocked {w.blocked}</ToneBadge>
          </p>
          {w.top.length > 0 && <ul aria-label="Open tasks" className="-mx-2 flex flex-col">{w.top.map((s) => <StepItem key={s.id} step={s} />)}</ul>}
          {w.debt.length > 0 && <ul aria-label="Debt" className="flex flex-wrap gap-1">{w.debt.map((d) => <li key={d.kind} title={d.tip} className="max-w-full"><ToneBadge tone={d.kind === "unverified" ? "warning" : "neutral"}>{d.label}</ToneBadge></li>)}</ul>}
        </>
      )}
      <button type="button" onClick={onOpenBoard} className={`flex min-h-8 items-center justify-center rounded-md border text-sm hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 ${FOCUS}`}>Open board</button>
    </>
  );
}
