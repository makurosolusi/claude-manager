// A quiet card of the Overview: its icon, its title and one live fact. Opened, it spans the row and shows the whole card.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { CardHeightGrip, type SetCardHeight } from "@/components/dock.card.height.tsx";
import { ICONS } from "@/components/workspace.dock.icons.ts";
import { factMarks } from "@/components/workspace.dock.marks.tsx";
import { CardBody, CountMark, dockCardDomId, DROP_RING, HEADER_ROOM, ReorderHandle, TILE_TITLE, TitleRow, WIDGET_BAND, WIDGET_CARD, WIDGET_HEAD, WIDGET_SLOT, WidgetHead, type CardCount, type CardReorder } from "@/components/workspace.dock.cards.tsx";
import { CardControls, NARROW_ON_HOVER, QuietControls } from "@/components/workspace.dock.menu.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { flyFrom } from "@/lib/move.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

export interface TileProps {
  id: DockCardId; title: string; head?: ReactNode;
  /** The one live fact while folded, its own number included; absent while it is still read. */
  fact?: string;
  /** The fact can name people: it is kept from a manager who reads this page. */
  privateMeta?: boolean;
  /** Beside the title once open, as on a big card. */
  count?: CardCount;
  warn?: boolean;
  open: boolean; wide: boolean; onToggle: (id: DockCardId, open: boolean) => void;
  /** The card's own tool, shown once it is open. */
  tool?: ReactNode;
  /** The "⋯" menu. */
  menu?: ReactNode;
  /** Reorder by drag or keyboard, as on a big card. */
  reorder?: CardReorder;
  /** Nothing was read yet: the tile is held as tall as it was, so nothing below it jumps. */
  pending?: boolean;
  /** The body's height he dragged it to; without `onHeight` there is no grip. */
  height?: number; onHeight?: SetCardHeight;
  children: ReactNode;
}

export function DockTile({ id, title, head, fact, privateMeta, count, warn, open, wide, onToggle, tool, menu, reorder, pending, height, onHeight, children }: TileProps) {
  const slot = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const held = useHeld<number>(heldName("ui:card.height", id));
  const keepHeight = held.hold;
  /** Open at his own height: nothing to hold back or to remember. */
  const sized = open && height !== undefined;
  useLayoutEffect(() => {
    const now = slot.current?.offsetHeight;
    if (!pending && !sized && now) keepHeight(now);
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
    <div ref={slot} data-widget={id} style={{ minHeight: pending && !sized ? held.data : undefined }} className={cn(WIDGET_SLOT, wide && "col-span-full", reorder?.over && DROP_RING)} onDragOver={reorder?.onDragOver} onDrop={reorder?.onDrop}>
      <details id={dockCardDomId(id)} open={open} onToggle={(e) => { if (e.currentTarget.open !== open) onToggle(id, e.currentTarget.open); }} className={cn(WIDGET_CARD, "h-full")}>
        {/* Closed, it is a full-width press target: the avatar may lie on it when there is no other place. */}
        <summary data-companion-row={open ? undefined : ""} onClick={() => { from.current = slot.current?.getBoundingClientRect() ?? null; }}
          // Closed, it fills the slot, so the two tiles of a row are equally tall.
          className={open ? cn(WIDGET_HEAD, HEADER_ROOM[[tool, reorder, menu].filter(Boolean).length]) : cn(WIDGET_BAND, "flex h-full min-h-14 flex-col gap-0.5 px-2.5 py-2", FOCUS)}>
          {open ? <WidgetHead id={id} title={title}><CountMark count={count} />{head}</WidgetHead> : (
            <>
              <span className={TILE_TITLE}>
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <TitleRow title={title} wraps>{head}</TitleRow>
              </span>
              <span className="flex min-w-0 items-center gap-1">
                {fact === undefined ? <SkeletonBar className="h-3.5 w-2/3" /> : <span data-drive={privateMeta ? "private" : undefined} title={fact} className={cn("line-clamp-2 min-w-0 flex-1 text-sm break-words", warn && TONE_CLASSES.warning.text)}>{factMarks(fact)}</span>}
                <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
              </span>
            </>
          )}
        </summary>
        <CardBody ref={body} height={height}>{children}</CardBody>
      </details>
      {open ? (
        <CardControls>
          {tool && <span className={cn("inline-flex", NARROW_ON_HOVER)}>{tool}</span>}
          {reorder && <span className={cn("inline-flex", NARROW_ON_HOVER)}><ReorderHandle title={title} r={reorder} /></span>}
          {menu}
        </CardControls>
      ) : <QuietControls title={title} reorder={reorder} menu={menu} />}
      {onHeight && open && <CardHeightGrip title={title} body={body} height={height} onHeight={onHeight} />}
    </div>
  );
}
