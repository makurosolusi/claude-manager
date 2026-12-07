import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { divisionHref } from "@/components/division.card.tsx";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { LiveWorkers } from "@/components/manager.session.worker.list.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf, iconOf } from "@/lib/divisions.view.ts";
import { fmtModel, fmtUsd, plural } from "@/lib/format.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import type { Speaker } from "@/lib/workspace.persona.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";
import { cardOf } from "@/lib/workspace.workers.ts";
import { contextLeft, taskText, workingFirst, workingNow, type Bot, type BotState } from "@/lib/workspace.team.ts";

/** Tone and plain word of each bot state; colour is never the only cue. */
export const STATE_TONE: Record<BotState, { tone: ToneKey; label: string }> = {
  idle: { tone: "neutral", label: "Idle" }, working: { tone: "info", label: "Working" }, paused: { tone: "warning", label: "Paused" },
  done: { tone: "success", label: "Done" }, stopped: { tone: "neutral", label: "Stopped" }, failed: { tone: "danger", label: "Failed" },
};
/** A face with a soft pulsing ring while its bot works (still under reduced motion). */
export function Face({ role, size, working, className }: { role: string; size: number; working?: boolean; className?: string }) {
  return (
    <span className={cn("relative inline-flex shrink-0 rounded-full", className)}>
      {working && <span aria-hidden className="absolute -inset-0.5 rounded-full ring-2 ring-tone-info-fg/60 motion-safe:animate-pulse" />}
      <AgentAvatar role={role} size={size} decorative />
    </span>
  );
}

/** "2m 05s" since an ISO time, ticking each second. */
export function Elapsed({ since }: { since: string }) {
  const now = useNow(SECOND_TICK_MS);
  return <span className="tabular-nums">{fmtSpan(now - Date.parse(since))}</span>;
}

/** Where a team row's actions go: a worker's live panel, and its card in the chat (by Agent call id). */
interface RowActions { onOpenWorker?: (taskId: string) => void; onJump?: (toolUseId: string) => void; workers?: readonly WorkerView[] | null }

const MENU_ITEM = `flex min-h-8 items-center rounded-md px-2 text-xs hover:bg-accent max-sm:min-h-11 ${FOCUS}`;

function BotRow({ bot: b, hidePaths, act }: { bot: Bot; hidePaths?: boolean; act: RowActions }) {
  const [menu, setMenu] = useState(false);
  const s = STATE_TONE[b.state];
  const task = b.worker?.description && taskText(b.worker.description, hidePaths);
  const w = b.worker;
  // A nested worker has no card of its own: its top-level ancestor's card stands in.
  const card = w?.toolUseId ? cardOf(w.toolUseId, act.workers ?? null) : undefined;
  const open = b.state === "working" && w && act.onOpenWorker ? () => act.onOpenWorker!(w.taskId) : () => setMenu((x) => !x);
  return (
    <li className="flex min-w-0 flex-col">
      <button type="button" onClick={open} aria-expanded={b.state === "working" ? undefined : menu} aria-label={b.state === "working" ? `${b.name}, working. Open its live view` : `${b.name}, ${s.label}. Actions`}
        className={`flex min-w-0 items-start gap-3 px-3 py-2.5 text-left hover:bg-accent/60 ${FOCUS}`}>
        <Face role={b.name} size={32} working={b.state === "working"} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">{b.name}</span>
            <ToneBadge tone={s.tone} className="ml-auto shrink-0">{s.label}</ToneBadge>
          </span>
          {b.job && <span className="line-clamp-1 text-xs text-muted-foreground">{b.job}</span>}
          {b.state === "working" && task && <span className="text-xs break-words">{task} · <Elapsed since={b.worker!.startedAt} /></span>}
          {b.state !== "working" && b.state !== "idle" && task && <span className="line-clamp-1 text-xs text-muted-foreground">Last: {task}</span>}
          <span className="text-xs text-muted-foreground tabular-nums">{fmtModel(b.model)} · {b.spendUsd === undefined ? "no spend yet" : fmtUsd(b.spendUsd)}</span>
        </div>
      </button>
      {menu && (
        <div className="flex flex-col gap-0.5 px-3 pb-2 pl-14">
          <a href={`#/agents/${encodeURIComponent(b.name)}`} className={MENU_ITEM}>Open bot page</a>
          {card && act.onJump && <button type="button" onClick={() => act.onJump!(card)} className={MENU_ITEM}>Recent work in this chat</button>}
          {w && act.onOpenWorker && <button type="button" onClick={() => act.onOpenWorker!(w.taskId)} className={MENU_ITEM}>Open its last run</button>}
        </div>
      )}
    </li>
  );
}

interface TeamProps {
  team: DivisionView;
  bots: Bot[];
  managerId: string;
  workers: WorkerView[] | null;
  readOnly: boolean;
  onWorkers?: (list: WorkerView[]) => void;
  /** Privacy mode (undefined until known): task lines show paths by their last part only. */
  hidePaths?: boolean;
  onOpenWorker?: (taskId: string) => void;
  onJump?: (toolUseId: string) => void;
}

/** The team as one header control: the manager's face with its bots' faces, "Default · Max + 10 bots", a pulse while bots work;
 *  a click opens the Team view. */
export function TeamBadge({ speaker, ...props }: TeamProps & { speaker: Speaker }) {
  const { team, bots, workers } = props;
  const busy = workingNow(workers).length;
  return (
    <Popover align="end" label={`${team.name} team`} trigger={(p) => (
      <button type="button" aria-haspopup="dialog" aria-label={`Team: ${team.name}, ${speaker.nickname} and ${plural(bots.length, "bot")}${busy ? `, ${busy} working` : ""}`} {...p}
        className={`inline-flex h-8 max-w-72 flex-none items-center gap-1.5 rounded-full border bg-card py-0.5 pr-2.5 pl-0.5 text-[13px] hover:bg-accent aria-expanded:bg-accent max-sm:min-h-11 max-sm:pr-1 ${FOCUS}`}>
        <span aria-hidden className="relative flex flex-none -space-x-1.5">
          <AgentAvatar role={speaker.role} icon={speaker.icon} size={24} manager decorative className="rounded-full ring-2 ring-card" />
          {workingFirst(bots).slice(0, 3).map((b) => <AgentAvatar key={b.name} role={b.name} size={24} decorative className="rounded-full ring-2 ring-card max-sm:hidden" />)}
          {busy > 0 && <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-card bg-tone-info-fg motion-safe:animate-pulse" />}
        </span>
        <span className="truncate font-medium max-sm:sr-only">{team.name}<span className="font-normal text-muted-foreground"> · {speaker.nickname} + {plural(bots.length, "bot")}</span></span>
        <ChevronDown aria-hidden className="size-3 flex-none opacity-60 max-sm:hidden" />
      </button>
    )}>
      <TeamView {...props} />
    </Popover>
  );
}

/** Who is on the team and what each bot is doing; Stop, Pause and Resume come from the Managers page's own worker list. */
export function TeamView({ team, bots, managerId, workers, readOnly, onWorkers, hidePaths, onOpenWorker, onJump }: TeamProps) {
  const Icon = iconOf(team);
  const busy = bots.filter((b) => b.state === "working").length;
  return (
    <section aria-label={`${team.name} team`} className="flex w-[min(420px,calc(100vw-1rem))] flex-col">
      <header className="flex items-start gap-3 border-b p-3">
        <span aria-hidden className={cn("flex size-10 flex-none items-center justify-center rounded-xl", colorOf(team))}><Icon className="size-5" /></span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold"><a href={divisionHref(team.id)} className={`rounded-sm underline-offset-2 hover:underline ${FOCUS}`}>{team.name}</a></h2>
          {team.purpose && <p className="line-clamp-2 text-xs text-muted-foreground">{team.purpose}</p>}
          <p className="text-xs text-muted-foreground">{plural(bots.length, "bot")} · {busy ? `${busy} working now` : "all quiet"}</p>
        </div>
      </header>
      {bots.length === 0 ? <p className="p-3 text-sm text-muted-foreground">This team has no bots yet. Add some on the Divisions page.</p>
        : <ul aria-label="Bots" className="flex flex-col divide-y">{workingFirst(bots).map((b) => <BotRow key={b.name} bot={b} hidePaths={hidePaths} act={{ onOpenWorker, onJump, workers }} />)}</ul>}
      {workers && workers.length > 0 && (
        <details className="border-t">
          <summary className={`flex min-h-10 cursor-pointer items-center px-3 text-sm font-medium max-sm:min-h-11 ${FOCUS}`}>Workers in this chat ({workers.length})</summary>
          <LiveWorkers managerId={managerId} workers={workers} readOnly={readOnly} onWorkers={onWorkers} />
        </details>
      )}
    </section>
  );
}

const RING_R = 9;
const RING_C = 2 * Math.PI * RING_R;
/** Context left (ring) and this chat's cost, with the details in a tooltip; the ring is hidden until the host reports a turn. */
export function ContextMeter({ usedPct, costUsd }: { usedPct: number | null; costUsd: number }) {
  const left = contextLeft(usedPct);
  if (left === null && costUsd <= 0) return null;
  const tone = left === null ? "text-muted-foreground" : left <= 10 ? "text-tone-danger-fg" : left <= 30 ? "text-tone-warning-fg" : "text-tone-success-fg";
  const tip = (
    <span className="flex flex-col gap-0.5 text-left">
      {left !== null && <span>Context: {left}% left ({100 - left}% used). Claude compacts the chat when it runs out.</span>}
      <span>This chat so far: {fmtUsd(costUsd)}, workers included.</span>
    </span>
  );
  return (
    <Tooltip side="bottom" focusable content={tip}>
      <span aria-label={`${left === null ? "" : `Context ${left}% left. `}Cost ${fmtUsd(costUsd)}`} className="inline-flex h-8 flex-none items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground tabular-nums">
        {left !== null && (
          <svg aria-hidden viewBox="0 0 24 24" className={cn("size-5 -rotate-90", tone)}>
            <circle cx="12" cy="12" r={RING_R} fill="none" strokeWidth="3" className="stroke-muted" />
            <circle cx="12" cy="12" r={RING_R} fill="none" strokeWidth="3" stroke="currentColor" strokeLinecap="round" strokeDasharray={RING_C} strokeDashoffset={RING_C * (1 - left / 100)} className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-500" />
          </svg>
        )}
        {left !== null && <span className="max-sm:hidden">{left}% left</span>}
        {costUsd > 0 && <span className="max-sm:hidden">· {fmtUsd(costUsd)}</span>}
      </span>
    </Tooltip>
  );
}
