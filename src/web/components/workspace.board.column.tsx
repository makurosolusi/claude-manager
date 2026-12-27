import type { DragEvent, ReactNode } from "react";
import { Pin, Plus, Tag } from "lucide-react";
import { Pager, usePager } from "@/components/pager.tsx";
import { StateBadge } from "@/components/state.badge.tsx";
import { STATUS_LOOK } from "@/components/workspace.board.card.tsx";
import { SWATCH_TEXT } from "@/components/workspace.projects.row.tsx";
import { CARD_GAP, slideOffset } from "@/lib/board.drag.ts";
import { cn } from "@/lib/cn.ts";
import type { BoardColumn } from "@/lib/workspace.board.ts";
import type { BoardStatus, CardFacts } from "@/lib/workspace.board.status.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    pinned: "Pinned", dropToPin: "Drop here to pin without changing the tag", addTo: (column: string) => `Add a project to ${column}`, add: "Add a project",
    status: { needs: "Needs you", working: "Working", ready: "Ready to check", quiet: "Quiet" },
  },
  {
    pinned: "Disematkan", dropToPin: "Taruh di sini untuk menyematkan tanpa mengubah tag", addTo: (column) => `Tambah proyek ke ${column}`, add: "Tambah proyek",
    status: { needs: "Menunggu Anda", working: "Bekerja", ready: "Siap dicek", quiet: "Tenang" },
  },
);

// The columns of the Workspace board: a status column (nothing to drop on), a tag column and the pinned strip, and the list
// that slides its cards apart around the slot where a dragged card would land. The board owns where that is and what a drop does.

/** Ready and Quiet cards on a page; Needs you and Working are never cut. */
export const BOARD_PAGE = 8;

export interface DropProps { /** The card would land here. */ hot: boolean; onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }

/** The dragged card as a list draws it: which one, its size along the list, and whether the others may slide yet. */
export interface Lift { id: string; size: number; moving: boolean }

/** A column's own opaque tone; its sticky header paints the same one, because cards scroll under it. */
const TONE = "bg-[var(--column,var(--card))]";
const COLUMN = `flex min-w-0 flex-col gap-2 rounded-xl p-2 ${TONE}`;
const HEADING = `sticky top-0 z-20 flex h-9 flex-none items-center gap-2 px-1 max-sm:min-h-11 ${TONE}`;
const COUNT = "text-xs tabular-nums text-muted-foreground";

export function StatusColumn({ id, cards, render }: { id: BoardStatus; cards: readonly CardFacts[]; render: (facts: CardFacts) => ReactNode }) {
  const name = SAY().status[id];
  const look = STATUS_LOOK[id];
  const paged = id === "ready" || id === "quiet";
  const { visible, pager } = usePager(cards, paged ? BOARD_PAGE : Math.max(1, cards.length));
  return (
    <section aria-label={name} data-board-column={id} className={COLUMN}>
      <header className={HEADING}>
        <StateBadge tone={look.tone} Icon={look.Icon} size="sm" />
        <h3 className="truncate text-sm font-semibold">{name}</h3>
        <span className={COUNT}>{cards.length}</span>
      </header>
      {visible.map(render)}
      <Pager {...pager} label={name} className="px-1" />
    </section>
  );
}

/**
 * The cards of one list. While one is dragged it leaves the flow (it stays mounted, or the browser never ends the drag), a
 * slot opens before the card at `at` and the cards from there on slide by the dragged card's size.
 */
export function SlotList({ cards, render, lift, at, sideways }: { cards: readonly ProjectNode[]; render: (n: ProjectNode) => ReactNode; lift: Lift | null; at: number | null; sideways?: boolean }) {
  const span = lift ? lift.size + CARD_GAP : 0;
  const size = lift ? (sideways ? { width: lift.size } : { height: lift.size }) : {};
  const slot = <div aria-hidden data-board-slot="" className={cn("pointer-events-none absolute left-0 top-0 rounded-lg bg-foreground/10", sideways ? "h-full" : "w-full")} style={size} />;
  const others = cards.filter((n) => n.root.id !== lift?.id).length;
  let index = 0;
  return (
    <>
      {cards.map((n) => {
        const id = n.root.id;
        // Sideways it keeps no width but still its height, so the strip stays as tall as before the pick up.
        if (id === lift?.id) return <div key={id} className={cn("pointer-events-none flex flex-col opacity-0", sideways ? "-mr-2 w-0 flex-none overflow-hidden" : "absolute")}>{render(n)}</div>;
        const k = index++;
        const slide = slideOffset(k, lift ? at : null, span);
        return (
          <div key={id} data-board-item={id} className={cn("relative flex flex-col", sideways && "flex-none")}>
            {lift && at === k && slot}
            <div className={cn("relative flex flex-col", lift?.moving && "motion-safe:transition-transform motion-safe:duration-(--motion-enter)")}
              style={slide ? { transform: sideways ? `translateX(${slide}px)` : `translateY(${slide}px)` } : undefined}>{render(n)}</div>
          </div>
        );
      })}
      {lift && at !== null && <div className="relative flex-none" style={size}>{at === others && slot}</div>}
    </>
  );
}

/** The column a card would land in: a step toward the foreground, its cards and the slot each a further step, so all stay apart. */
const HOT = cn(
  "[--column:color-mix(in_oklab,var(--card),var(--foreground)_4%)]",
  "[&_[data-board-card]]:bg-[color-mix(in_oklab,var(--surface-hover),var(--foreground)_6%)]",
  "[&_[data-board-slot]]:bg-foreground/20",
);

/** The strip across the top of the Tag view: a drop here pins the project and leaves its tag alone. */
export function PinnedStrip({ children, empty, active, hot, onDragOver, onDrop }: DropProps & { children: ReactNode; /** Nothing is pinned. */ empty: boolean; /** A card is held: say what a drop here does. */ active: boolean }) {
  return (
    <section aria-label={SAY().pinned} data-board-pinned="" data-board-column="pinned" onDragOver={onDragOver} onDrop={onDrop}
      className={cn("flex flex-none flex-col gap-2 rounded-xl px-3 py-2.5", TONE, hot && HOT)}>
      <p className="flex min-w-0 items-center gap-x-2 text-xs font-medium text-muted-foreground">
        <Pin aria-hidden className="size-3.5 flex-none" />{SAY().pinned}{(active || empty) && <span className="truncate font-normal">{SAY().dropToPin}</span>}
      </p>
      {/* Empty, the strip is its one row whatever happens over it; the list stays for the drop to measure. */}
      <div data-board-list="" className={cn("relative flex gap-2 overflow-x-auto pb-0.5", empty && "hidden")}>{!empty && children}</div>
    </section>
  );
}

/** One tag (or Untagged): a tag picture in its colour, a header with the count, and its cards. */
export function BoardColumnView({ column, count, children, onAdd, adding, hot, onDragOver, onDrop }: DropProps & { column: BoardColumn; /** Cards after the drop, while one is dragged. */ count: number; children: ReactNode; /** The header "+"; absent: no button. */ onAdd?: () => void; /** The picker open under the header. */ adding?: ReactNode }) {
  const tag = column.tag;
  return (
    <section aria-label={column.name} data-tag-drop={column.id ?? ""} data-board-column={column.id ?? ""} onDragOver={onDragOver} onDrop={onDrop}
      className={cn(COLUMN, "self-stretch", hot && HOT)}>
      <header className={HEADING}>
        <Tag aria-hidden className={cn("size-3.5 flex-none", tag ? SWATCH_TEXT[tag.color] : "text-muted-foreground")} />
        <h3 className="min-w-0 truncate text-sm font-semibold">{column.name}</h3>
        {count > 0 && <span className={COUNT}>{count}</span>}
        {onAdd && (
          <button type="button" onClick={onAdd} aria-label={SAY().addTo(column.name)} aria-expanded={adding ? true : undefined} title={SAY().add}
            className="ml-auto flex size-7 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:size-11"><Plus aria-hidden className="size-4" /></button>
        )}
      </header>
      {adding}
      <div data-board-list="" className="relative flex flex-1 flex-col gap-2">{children}</div>
    </section>
  );
}
