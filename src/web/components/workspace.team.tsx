import { useState } from "react";
import { divisionHref } from "@/components/division.card.tsx";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { LiveWorkers } from "@/components/manager.session.worker.list.tsx";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf, iconOf } from "@/lib/divisions.view.ts";
import { fmtModel, fmtUsd, plural } from "@/lib/format.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";
import { cardOf } from "@/lib/workspace.workers.ts";
import { taskText, workingFirst, type Bot, type BotState } from "@/lib/workspace.team.ts";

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
  const label = b.nickname && b.nickname !== b.name ? `${b.nickname} (${b.name})` : b.name;
  const task = b.worker?.description && taskText(b.worker.description, hidePaths);
  const w = b.worker;
  // A nested worker has no card of its own: its top-level ancestor's card stands in.
  const card = w?.toolUseId ? cardOf(w.toolUseId, act.workers ?? null) : undefined;
  const open = b.state === "working" && w && act.onOpenWorker ? () => act.onOpenWorker!(w.taskId) : () => setMenu((x) => !x);
  return (
    <li className="flex min-w-0 flex-col">
      <button type="button" onClick={open} aria-expanded={b.state === "working" ? undefined : menu} aria-label={b.state === "working" ? `${label}, working. Open its live view` : `${label}, ${s.label}. Actions`}
        className={`flex min-w-0 items-start gap-3 px-3 py-2.5 text-left hover:bg-accent/60 ${FOCUS}`}>
        <Face role={b.name} size={32} working={b.state === "working"} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <Truncate className="text-sm font-medium">{label}</Truncate>
            <ToneBadge tone={s.tone} className="ml-auto shrink-0">{s.label}</ToneBadge>
          </span>
          {b.job && <Truncate className="text-xs text-muted-foreground">{b.job}</Truncate>}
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

export interface TeamProps {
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
  /** Replaces the default 420 px popover width (the dock gives it the card's width). */
  className?: string;
  /** Bots listed before "Show more" (the dock card passes its widget cap); unset lists them all. */
  botCap?: number;
}

/** Who is on the team and what each bot is doing; Stop, Pause and Resume come from the Managers page's own worker list. */
export function TeamView({ team, bots, managerId, workers, readOnly, onWorkers, hidePaths, onOpenWorker, onJump, botCap, className = "w-[min(420px,calc(100vw-1rem))]" }: TeamProps) {
  const list = useShowMore(workingFirst(bots), { initial: botCap ?? Infinity });
  const Icon = iconOf(team);
  const busy = bots.filter((b) => b.state === "working").length;
  return (
    <section aria-label={`${team.name} team`} className={cn("flex flex-col", className)}>
      <header className="flex items-start gap-3 border-b p-3">
        <span aria-hidden className={cn("flex size-10 flex-none items-center justify-center rounded-xl", colorOf(team))}><Icon className="size-5" /></span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold"><a href={divisionHref(team.id)} className={`inline-flex rounded-sm underline-offset-2 hover:underline max-sm:min-h-11 max-sm:items-center ${FOCUS}`}>{team.name}</a></h2>
          {team.purpose && <p className="line-clamp-2 text-xs text-muted-foreground">{team.purpose}</p>}
          <p className="text-xs text-muted-foreground">{plural(bots.length, "bot")} · {busy ? `${busy} working now` : "all quiet"}</p>
        </div>
      </header>
      {bots.length === 0 ? <p className="p-3 text-sm text-muted-foreground">This team has no bots yet. Add some on the Divisions page.</p>
        : <ul aria-label="Bots" className="flex flex-col divide-y">{list.visible.map((b) => <BotRow key={b.name} bot={b} hidePaths={hidePaths} act={{ onOpenWorker, onJump, workers }} />)}</ul>}
      <ShowMore left={list.left} onMore={list.more} className="px-3" />
      {workers && workers.length > 0 && (
        <details className="border-t">
          <summary className={`flex min-h-10 cursor-pointer items-center px-3 text-sm font-medium max-sm:min-h-11 ${FOCUS}`}>Workers in this chat ({workers.length})</summary>
          <LiveWorkers managerId={managerId} workers={workers} readOnly={readOnly} onWorkers={onWorkers} />
        </details>
      )}
    </section>
  );
}

/** Text colour of the context left: red under 10 %, amber under 30 %, green above, muted when unknown. */
export const leftTone = (left: number | null) => (left === null ? "text-muted-foreground" : left <= 10 ? "text-tone-danger-fg" : left <= 30 ? "text-tone-warning-fg" : "text-tone-success-fg");
