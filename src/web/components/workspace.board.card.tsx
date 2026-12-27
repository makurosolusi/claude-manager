import type { DragEvent, KeyboardEvent } from "react";
import { CircleCheck, Folder, Hammer, MoreHorizontal, Pause, Pin, Tag, TriangleAlert, type LucideIcon } from "lucide-react";
import { PressButton, RequestDetails } from "@/components/approval.actions.tsx";
import { BTN } from "@/components/approval.parts.tsx";
import { backAt } from "@/components/needs.act.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StateBadge, type StateMotion } from "@/components/state.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { BoardAsk } from "@/components/workspace.board.ask.ts";
import { DotLine, WhoMark } from "@/components/workspace.projects.mark.tsx";
import { SWATCH_TEXT } from "@/components/workspace.projects.row.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtDuration, fmtInt, fmtRelative, plural } from "@/lib/format.ts";
import { sayOf } from "@/lib/host.say.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import type { NeedButton } from "@/lib/overview.suggest.ts";
import type { BoardAct, BoardStatus, CardFacts } from "@/lib/workspace.board.status.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    pinned: "Pinned", menu: (name: string) => `${name} actions`, tag: (name: string, tag: string) => `${name}: tag ${tag}`,
    working: "Working", active: "active", waiting: "Waiting", failed: "Stopped by an error", finished: "Finished", quiet: "Quiet", waitsFor: "Waiting for you", toCheck: "Ready for your check.",
    restarts: (why: string, at: string) => `${why}, starts again ${at}`, restartsOnly: (at: string) => `Paused: starts again ${at}`,
    helpers: (n: number) => plural(n, "helper"), tasks: (n: number) => plural(n, "open task"), more: (n: number) => `${n} to check`,
    act: { answer: "Answer", allow: "See and decide", check: "Check", open: "Open" },
  },
  {
    pinned: "Disematkan", menu: (name) => `Menu ${name}`, tag: (name, tag) => `${name}: tag ${tag}`,
    working: "Bekerja", active: "aktif", waiting: "Menunggu", failed: "Berhenti karena error", finished: "Selesai", quiet: "Tenang", waitsFor: "Menunggu Anda", toCheck: "Siap Anda cek.",
    restarts: (why, at) => `${why}, lanjut ${at}`, restartsOnly: (at) => `Dijeda: lanjut ${at}`,
    helpers: (n) => `${fmtInt(n)} helper`, tasks: (n) => `${fmtInt(n)} tugas terbuka`, more: (n) => `${fmtInt(n)} perlu dicek`,
    act: { answer: "Jawab", allow: "Lihat dan putuskan", check: "Cek", open: "Buka" },
  },
);

// One project on the Workspace board. A card with something going on says who does what and since when and carries its
// buttons; a quiet one is a few short lines. The name is stretched over the card; the chip, "⋯" and the buttons stand above it.

export const STATUS_LOOK: Record<BoardStatus, { tone: ToneKey; Icon: LucideIcon; motion?: StateMotion }> = {
  needs: { tone: "warning", Icon: NEEDS_ICON, motion: "nudge" },
  working: { tone: "info", Icon: Hammer, motion: "work" },
  ready: { tone: "success", Icon: CircleCheck },
  quiet: { tone: "neutral", Icon: Folder },
};

export interface BoardCardProps {
  facts: CardFacts; now: number; selected: boolean; editable: boolean; compact?: boolean;
  /** The tag shown as a chip (the Status view; in the Tag view the column says it). */ tag?: SidebarGroup;
  onOpen: (project: string) => void; onDragStart?: (project: string) => void; onDragEnd?: () => void;
  onMenu?: (at: { x: number; y: number }, node: CardFacts["node"]) => void; onAct?: (act: BoardAct) => void;
  /** A tool approval answered right on the card, with the buttons of the "Needs you" list. */
  ask?: BoardAsk | null; busy?: boolean; onDecide?: (button: NeedButton) => void;
  /** A stopped card: why, and its one button. */ failure?: { why: string; label: string; press: () => void };
  /** Just placed: a short soft highlight. */ settled?: boolean;
  /** Alt+arrows on the card: the move without a mouse. */ onKeyMove?: (project: string, e: KeyboardEvent) => void;
}

const RAISED = "relative z-10";

/** The pointer carries a lifted, slightly tilted copy of the card; the copy only has to live until the browser took its picture. */
function liftImage(e: DragEvent): void {
  const card = e.currentTarget as HTMLElement;
  if (!e.dataTransfer.setDragImage || !card.cloneNode) return;
  const box = card.getBoundingClientRect();
  const holder = document.createElement("div");
  holder.className = "pointer-events-none fixed -left-[9999px] top-0 p-4";
  const copy = card.cloneNode(true) as HTMLElement;
  copy.style.width = `${box.width}px`;
  copy.classList.add("shadow-lg", "motion-safe:rotate-2");
  holder.appendChild(copy);
  document.body.appendChild(holder);
  e.dataTransfer.setDragImage(holder, e.clientX - box.left + 16, e.clientY - box.top + 16);
  setTimeout(() => holder.remove(), 0);
}

export function BoardCard({ facts, now, selected, editable, compact, tag, onOpen, onDragStart, onDragEnd, onMenu, onAct, ask, busy, onDecide, failure, settled, onKeyMove }: BoardCardProps) {
  const t = SAY();
  const { node, status, lead, act, paused } = facts;
  const id = node.root.id;
  const rich = status !== "quiet" && !compact;
  const look = facts.failed ? { tone: "danger" as const, Icon: TriangleAlert, motion: "nudge" as const } : paused ? { tone: "warning" as const, Icon: Pause } : STATUS_LOOK[status];
  const who = lead && (lead.call || lead.agent) ? { animal: lead.animal, name: callNameOf({ callName: lead.call, agent: lead.agent ?? "manager" }), role: lead.agent } : null;
  const state = lead ? chatWords(lead.state) : "";
  const mark = lead ? markOf(lead.state) : null;
  const need = act?.need ? sayOf(act.need).title : "";
  const doing = status === "working" ? facts.now ?? t.working : status === "needs" ? failure?.why ?? ask?.title ?? (need || state || t.waitsFor) : need || lead?.title || t.toCheck;
  const finishedAt = act?.need ? new Date(act.need.at).toISOString() : lead?.at;
  const headline = status === "working" ? t.working : status === "ready" ? (finishedAt ? `${t.finished} ${fmtRelative(finishedAt, now)}` : t.finished) : status === "needs" ? (facts.failed ? t.failed : t.waiting) : "";
  // A chat's own turn names no start, so its last sign of life stands in, and says that is what it is.
  const age = facts.since !== null ? fmtDuration(Math.max(0, now - facts.since)) : status === "working" && lead?.at ? `${t.active} ${fmtRelative(lead.at, now)}` : "";
  const held = paused && (paused.until === null ? state : lead?.state.reason === "resuming" ? t.restartsOnly(backAt(paused.until, now)) : t.restarts(state, backAt(paused.until, now)));
  const about = [!paused && state, lead?.title].filter(Boolean).join(" · ");
  const toCheck = facts.ready > (status === "ready" ? 1 : 0) && t.more(facts.ready);
  const menu = onMenu && ((e: { currentTarget: HTMLElement }) => { const r = e.currentTarget.getBoundingClientRect(); onMenu({ x: r.left, y: r.bottom + 4 }, node); });
  const chip = tag && (
    <button type="button" disabled={!menu} onClick={menu} aria-label={t.tag(node.root.name, tag.name)}
      className={cn(RAISED, "group/chip inline-flex h-6 min-w-0 max-w-40 items-center text-xs text-muted-foreground enabled:hover:text-foreground max-sm:h-11")}>
      {/* The pill stays small on a phone; the button around it is the 44px target. */}
      <span className="flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-background/60 px-2 group-enabled/chip:group-hover/chip:bg-surface-hover">
        <Tag aria-hidden className={cn("size-3 flex-none", SWATCH_TEXT[tag.color])} />
        <span className="truncate">{tag.name}</span>
      </span>
    </button>
  );
  return (
    <div data-board-card={id} data-status={status} draggable={editable && !!onDragStart} title={node.root.path_display}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; liftImage(e); onDragStart?.(id); }} onDragEnd={onDragEnd}
      onKeyDown={onKeyMove && ((e) => { if (e.altKey && /^Arrow/.test(e.key)) onKeyMove(id, e); })}
      onContextMenu={onMenu && ((e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY }, node); })}
      className={cn("group relative flex min-w-0 flex-col rounded-lg bg-surface-hover text-sm hover:bg-[color-mix(in_oklab,var(--surface-hover)_94%,var(--foreground))] has-[[data-board-open]:focus-visible]:outline-2 has-[[data-board-open]:focus-visible]:outline-ring motion-safe:transition-colors",
        rich ? "gap-3 p-4" : "gap-1.5 px-3.5 py-2.5", selected && "outline-1 outline-foreground/30", compact && "w-60 flex-none", settled && "bg-[color-mix(in_oklab,var(--surface-hover)_88%,var(--foreground))] motion-safe:duration-500")}>
      <div className={cn("flex min-w-0 gap-2.5", rich ? "items-start" : "items-center")}>
        {(rich || paused) && <StateBadge tone={look.tone} Icon={look.Icon} motion={"motion" in look ? look.motion : undefined} size={rich ? "md" : "sm"} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <button type="button" data-board-open="" onClick={() => onOpen(id)}
            className={cn("min-w-0 cursor-pointer text-left font-semibold outline-none after:absolute after:inset-0 after:rounded-lg", rich ? "line-clamp-2 text-base leading-6 [overflow-wrap:anywhere]" : "truncate")}>{node.root.name}</button>
          {rich && (
            <span data-slot="headline" className="text-xs text-muted-foreground">
              {headline}{age && status !== "ready" && <span className="tabular-nums"> · {age}</span>}
            </span>
          )}
        </div>
        <span className="flex flex-none items-center gap-1.5 text-xs text-muted-foreground">
          {node.pinned && <Pin role="img" aria-label={t.pinned} className="size-3.5" />}
          {!rich && facts.at && <RelativeTime iso={facts.at} />}
          {menu && (
            <button type="button" onClick={menu} aria-label={t.menu(node.root.name)} aria-haspopup="menu"
              className={cn(RAISED, "-my-1 -mr-1.5 flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-foreground max-sm:size-11")}><MoreHorizontal aria-hidden className="size-4" /></button>
          )}
        </span>
      </div>
      {rich && (
        <div className="flex min-w-0 flex-col gap-1.5">
          {who && <span className="flex min-w-0 text-xs"><WhoMark who={who} mark={mark} state={lead?.state} /></span>}
          {doing !== headline && <p data-slot="doing" title={failure?.why} className="line-clamp-3 break-words leading-5">{doing}</p>}
          {ask && (
            <div className={cn(RAISED, "flex min-w-0 flex-col gap-1.5")}>
              {/* What he would allow is never cut: a long one wraps and scrolls. */}
              <pre data-slot="command" tabIndex={0} className="max-h-32 overflow-auto rounded-md bg-background/60 px-2 py-1.5 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{ask.command}</pre>
              <RequestDetails warning={ask.warning} details={ask.details} shown={ask.shown} />
            </div>
          )}
          <DotLine slot="facts" parts={[
            facts.helpers > 0 && <span key="helpers">{t.helpers(facts.helpers)}</span>,
            facts.open > 0 && <span key="tasks">{t.tasks(facts.open)}</span>,
            toCheck && <span key="check">{toCheck}</span>,
          ]} />
        </div>
      )}
      {!rich && (who || about || chip) && (
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {who && <WhoMark who={who} mark={mark} state={lead?.state} />}
          {about && <span data-slot="about" className="min-w-0 truncate">{about}</span>}
          {chip && <span className="ml-auto flex max-w-[50%] flex-none">{chip}</span>}
        </div>
      )}
      {held && <p data-slot="paused" className="break-words text-xs text-tone-warning-fg">{held}</p>}
      {rich && (chip || (act && onAct) || (ask && onDecide)) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {chip}
          {ask && onDecide ? (
            <span className="ml-auto flex min-w-0 flex-wrap justify-end gap-2 max-sm:w-full">
              {ask.buttons.map((b, n) => <PressButton key={b.label} label={b.label} twice={!!b.twice} variant={n === 0 && !b.twice ? "default" : "outline"} disabled={busy} className={cn(RAISED, BTN)} onPress={() => onDecide(b)} />)}
            </span>
          ) : act && onAct && <Button type="button" size="sm" disabled={busy} onClick={() => (failure ? failure.press() : onAct(act))} className={cn(RAISED, "ml-auto")}>{failure?.label ?? t.act[act.kind]}</Button>}
        </div>
      )}
    </div>
  );
}
