// A quiet card of the Overview: its icon, its title and one live fact. Opened, it spans the row and shows the whole card.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Activity, BellRing, CalendarClock, ChevronRight, Clapperboard, Globe, GraduationCap, History, Images, ListChecks, MessageSquare, NotebookPen, Send, Users, type LucideIcon } from "lucide-react";
import { CountMark, dockCardDomId, TitleRow, WIDGET_BAND, WIDGET_BODY, WIDGET_CARD, WIDGET_HEAD, WIDGET_SLOT, WidgetHead, type CardCount } from "@/components/workspace.dock.cards.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { flyFrom } from "@/lib/move.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

const ICONS: Record<DockCardId, LucideIcon> = {
  video: Clapperboard, needs: BellRing, since: History, work: ListChecks, requests: MessageSquare, now: Activity, coming: CalendarClock,
  people: Users, browser: Globe, files: Images, notes: NotebookPen, telegram: Send, learning: GraduationCap,
};

export interface TileProps {
  id: DockCardId; title: string; head?: ReactNode;
  /** The one live fact while folded, its own number included; absent while it is still read. */
  fact?: string;
  /** Beside the title once open, as on a big card. */
  count?: CardCount;
  warn?: boolean;
  open: boolean; wide: boolean; onToggle: (id: DockCardId, open: boolean) => void;
  /** The "⋯" menu, and the card's own tool once it is open. */
  controls?: ReactNode;
  /** A second card drawn inside this one keeps its DOM id. */
  anchor?: DockCardId;
  /** Nothing was read yet: the tile is held as tall as it was, so nothing below it jumps. */
  pending?: boolean;
  children: ReactNode;
}

export function DockTile({ id, title, head, fact, count, warn, open, wide, onToggle, controls, anchor, pending, children }: TileProps) {
  const slot = useRef<HTMLDivElement>(null);
  const height = useHeld<number>(heldName("ui:card.height", id));
  const keepHeight = height.hold;
  useLayoutEffect(() => {
    const now = slot.current?.offsetHeight;
    if (!pending && now) keepHeight(now);
  });
  /** Where it stood when he pressed it. */
  const from = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const el = slot.current;
    if (!el || !from.current) return;
    flyFrom(el, from.current);
    from.current = null;
    if (open) el.scrollIntoView({ block: "nearest" });
  }, [open, wide]);
  const Icon = ICONS[id];
  return (
    <div ref={slot} data-widget={id} style={{ minHeight: pending ? height.data : undefined }} className={cn(WIDGET_SLOT, wide && "col-span-full")}>
      <details id={dockCardDomId(id)} open={open} onToggle={(e) => { if (e.currentTarget.open !== open) onToggle(id, e.currentTarget.open); }} className={cn(WIDGET_CARD, "h-full")}>
        <summary onClick={() => { from.current = slot.current?.getBoundingClientRect() ?? null; }}
          // Closed, it fills the slot, so the two tiles of a row are equally tall.
          className={open ? cn(WIDGET_HEAD, "pr-[4.5rem] max-sm:pr-[6.75rem]") : cn(WIDGET_BAND, "flex h-full min-h-14 flex-col gap-0.5 px-2.5 py-2", FOCUS)}>
          {open ? <WidgetHead title={title}><CountMark count={count} />{head}</WidgetHead> : (
            <>
              <span className="flex min-w-0 items-center gap-1.5 pr-6 text-xs text-muted-foreground max-sm:pr-10">
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <TitleRow title={title}>{head}</TitleRow>
              </span>
              <span className="flex min-w-0 items-center gap-1">
                {fact === undefined ? <SkeletonBar className="h-3.5 w-2/3" /> : <span title={fact} className={cn("line-clamp-2 min-w-0 flex-1 text-sm break-words", warn && TONE_CLASSES.warning.text)}>{fact}</span>}
                <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
              </span>
            </>
          )}
        </summary>
        <div className={WIDGET_BODY}>{anchor && <span id={dockCardDomId(anchor)} />}{children}</div>
      </details>
      {controls}
    </div>
  );
}
