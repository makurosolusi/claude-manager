import { BellRing, CircleCheck, Folder, Hammer, MoreHorizontal, Pin, TriangleAlert, type LucideIcon } from "lucide-react";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StateBadge, type StateMotion } from "@/components/state.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DotLine, WhoMark } from "@/components/workspace.projects.mark.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtDuration, fmtInt, plural } from "@/lib/format.ts";
import { sayOf } from "@/lib/host.say.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import type { BoardAct, BoardStatus, CardFacts } from "@/lib/workspace.board.status.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { chatWords } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    pinned: "Pinned", menu: (name: string) => `${name} actions`, tag: (name: string, tag: string) => `${name}: tag ${tag}`,
    working: "Working", waiting: "Waiting", failed: "Stopped by an error", finished: "Finished", quiet: "Quiet", waitsFor: "Waiting for you", toCheck: "Finished, ready for your check.",
    helpers: (n: number) => plural(n, "helper"), tasks: (n: number) => plural(n, "open task"), more: (n: number) => `${n} to check`,
    act: { answer: "Answer", allow: "Allow or deny", check: "Check", open: "Open" },
  },
  {
    pinned: "Disematkan", menu: (name) => `Menu ${name}`, tag: (name, tag) => `${name}: tag ${tag}`,
    working: "Bekerja", waiting: "Menunggu", failed: "Berhenti karena error", finished: "Selesai", quiet: "Tenang", waitsFor: "Menunggu Anda", toCheck: "Selesai, siap Anda cek.",
    helpers: (n) => `${fmtInt(n)} helper`, tasks: (n) => `${fmtInt(n)} tugas terbuka`, more: (n) => `${fmtInt(n)} perlu dicek`,
    act: { answer: "Jawab", allow: "Izinkan atau tolak", check: "Cek", open: "Buka" },
  },
);

// One project on the Workspace board. A card with something going on says who does what and since when and carries one
// button; a quiet one is two short lines. The name is stretched over the card; the chip, "⋯" and the button stand above it.

export const STATUS_LOOK: Record<BoardStatus, { tone: ToneKey; Icon: LucideIcon; motion?: StateMotion }> = {
  needs: { tone: "warning", Icon: BellRing, motion: "nudge" },
  working: { tone: "info", Icon: Hammer, motion: "work" },
  ready: { tone: "success", Icon: CircleCheck },
  quiet: { tone: "neutral", Icon: Folder },
};

export interface BoardCardProps {
  facts: CardFacts; now: number; selected: boolean; editable: boolean; compact?: boolean;
  /** The tag shown as a chip (the Status view; in the Tag view the column says it). */ tag?: SidebarGroup;
  onOpen: (project: string) => void; onDragStart?: (project: string) => void; onDragEnd?: () => void;
  onMenu?: (at: { x: number; y: number }, node: CardFacts["node"]) => void; onAct?: (act: BoardAct) => void;
}

const RAISED = "relative z-10";

export function BoardCard({ facts, now, selected, editable, compact, tag, onOpen, onDragStart, onDragEnd, onMenu, onAct }: BoardCardProps) {
  const t = SAY();
  const { node, status, lead, act } = facts;
  const id = node.root.id;
  const rich = status !== "quiet" && !compact;
  const look = facts.failed ? { tone: "danger" as const, Icon: TriangleAlert, motion: "nudge" as const } : STATUS_LOOK[status];
  const who = lead && (lead.call || lead.agent) ? { animal: lead.animal, name: callNameOf({ callName: lead.call, agent: lead.agent ?? "manager" }), role: lead.agent } : null;
  const state = lead ? chatWords(lead.state) : "";
  const headline = status === "working" ? t.working : status === "ready" ? t.finished : status === "needs" ? (facts.failed ? t.failed : t.waiting) : "";
  const doing = status === "working" ? facts.now ?? t.working : status === "needs" ? (act?.need ? sayOf(act.need).title : state || t.waitsFor) : act?.need ? sayOf(act.need).title : t.toCheck;
  const toCheck = facts.ready > (status === "ready" ? 1 : 0) && t.more(facts.ready);
  const menu = onMenu && ((e: { currentTarget: HTMLElement }) => { const r = e.currentTarget.getBoundingClientRect(); onMenu({ x: r.left, y: r.bottom + 4 }, node); });
  const chip = tag && (
    <button type="button" disabled={!menu} onClick={menu} aria-label={t.tag(node.root.name, tag.name)}
      className={cn(RAISED, "group/chip inline-flex h-6 min-w-0 max-w-40 items-center text-xs text-muted-foreground enabled:hover:text-foreground max-sm:h-11")}>
      {/* The pill stays small on a phone; the button around it is the 44px target. */}
      <span className="flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-background/60 px-2 group-enabled/chip:group-hover/chip:bg-surface-hover">
        <span aria-hidden className={cn("size-2 flex-none rounded-full", SWATCH[tag.color])} />
        <span className="truncate">{tag.name}</span>
      </span>
    </button>
  );
  return (
    <div data-board-card={id} data-status={status} draggable={editable && !!onDragStart} title={node.root.path_display}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; onDragStart?.(id); }} onDragEnd={onDragEnd}
      onContextMenu={onMenu && ((e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY }, node); })}
      className={cn("group relative flex min-w-0 flex-col rounded-lg bg-surface-hover text-sm hover:bg-[color-mix(in_oklab,var(--surface-hover)_94%,var(--foreground))] has-[[data-board-open]:focus-visible]:outline-2 has-[[data-board-open]:focus-visible]:outline-ring motion-safe:transition-colors",
        rich ? "gap-3 p-4" : "gap-1.5 px-3.5 py-2.5", selected && "outline-1 outline-foreground/30", compact && "w-60 flex-none")}>
      <div className="flex min-w-0 items-start gap-2.5">
        {rich && <StateBadge tone={look.tone} Icon={look.Icon} motion={look.motion} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <button type="button" data-board-open="" onClick={() => onOpen(id)}
            className={cn("min-w-0 cursor-pointer text-left font-semibold outline-none after:absolute after:inset-0 after:rounded-lg", rich ? "line-clamp-2 text-base leading-6 [overflow-wrap:anywhere]" : "truncate")}>{node.root.name}</button>
          {rich && (
            <span data-slot="headline" className="text-xs text-muted-foreground">
              {headline}{facts.since !== null && <span className="tabular-nums"> · {fmtDuration(Math.max(0, now - facts.since))}</span>}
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
          {who && <span className="flex min-w-0 text-xs"><WhoMark who={who} /></span>}
          {doing !== headline && <p data-slot="doing" className="line-clamp-3 break-words leading-5">{doing}</p>}
          <DotLine slot="facts" parts={[
            facts.helpers > 0 && <span key="helpers">{t.helpers(facts.helpers)}</span>,
            facts.open > 0 && <span key="tasks">{t.tasks(facts.open)}</span>,
            toCheck && <span key="check">{toCheck}</span>,
          ]} />
        </div>
      )}
      {!rich && (who || state || chip) && (
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {who && <WhoMark who={who} />}
          {state && <span className="min-w-0 truncate">{state}</span>}
          {chip && <span className="ml-auto flex max-w-[50%] flex-none">{chip}</span>}
        </div>
      )}
      {rich && (chip || (act && onAct)) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {chip}
          {act && onAct && <Button type="button" size="sm" onClick={() => onAct(act)} className={cn(RAISED, "ml-auto")}>{t.act[act.kind]}</Button>}
        </div>
      )}
    </div>
  );
}
