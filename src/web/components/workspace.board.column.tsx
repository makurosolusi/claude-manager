import type { DragEvent, KeyboardEvent, ReactNode } from "react";
import { Folder, Pin, Plus, Tag } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";
import { BG_CLASS, bgStyle } from "@/components/workspace.projects.tagdrop.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { CARD_GAP, slideOffset } from "@/lib/board.drag.ts";
import { ageOf, sessionLine, type BoardColumn } from "@/lib/workspace.board.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";

// The pieces of the Workspace board: the pinned strip, a tag column, a project card and the list that slides its cards
// apart around the slot where a dragged card would land. The board owns where that is and what a drop does.

const SAY = words(
  { pinned: "Pinned", dropToPin: "— Drop here to pin without changing status", addTo: (column: string) => `Add a project to ${column}`, add: "Add a project" },
  { pinned: "Disematkan", dropToPin: "— Taruh di sini untuk menyematkan tanpa mengubah status", addTo: (column) => `Tambah proyek ke ${column}`, add: "Tambah proyek" },
);

export interface DropProps { /** The card would land here. */ hot: boolean; onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }

/** The dragged card as a list draws it: which one, its size along the list, and whether the others may slide yet. */
export interface Lift { id: string; size: number; moving: boolean }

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

const MOVE_KEYS = ["Alt+ArrowUp", "Alt+ArrowDown", "Alt+ArrowLeft", "Alt+ArrowRight"].join(" ");

interface CardProps {
  node: ProjectNode; now: number; selected: boolean; compact?: boolean; editable: boolean; /** Just placed: a short soft highlight. */ settled: boolean;
  onOpen: (id: string) => void; onDragStart: (id: string) => void; onDragEnd: () => void; onKeyMove: (id: string, e: KeyboardEvent) => void;
}

export function BoardCard({ node, now, selected, compact, settled, onOpen, onDragStart, onDragEnd, onKeyMove, editable }: CardProps) {
  const id = node.root.id;
  const line = sessionLine(node);
  const age = ageOf(node, now);
  return (
    <div role="button" tabIndex={0} draggable={editable} data-board-card={id} title={node.root.path_display}
      aria-keyshortcuts={editable ? MOVE_KEYS : undefined}
      onClick={() => onOpen(id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(id); } else if (editable && e.altKey && /^Arrow/.test(e.key)) onKeyMove(id, e); }}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; liftImage(e); onDragStart(id); }} onDragEnd={onDragEnd}
      className={cn("flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border bg-card px-2.5 py-2 text-left text-sm shadow-xs hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring motion-safe:transition-colors motion-safe:duration-500", selected && "border-primary", compact && "w-56 flex-none", settled && "bg-muted")}>
      <span className="flex min-w-0 items-center gap-1.5">
        <Folder aria-hidden className="size-3.5 flex-none text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{node.root.name}</span>
        {node.pinned && <Pin aria-label={SAY().pinned} className="size-3 flex-none text-muted-foreground" />}
        {age && <span className="flex-none text-[11px] text-muted-foreground">{age}</span>}
      </span>
      {line && <span className="truncate pl-5 text-xs text-muted-foreground">{line}</span>}
    </div>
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
        if (id === lift?.id) return <div key={id} className="pointer-events-none absolute flex flex-col opacity-0">{render(n)}</div>;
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

/** A lighter tone over whatever background a box has (the tag's tint stays). */
const HOT = "shadow-[inset_0_0_0_100vmax_color-mix(in_srgb,var(--foreground)_5%,transparent)]";

/** The strip across the top: a drop here pins the project and leaves its tag alone. */
export function PinnedStrip({ children, hot, onDragOver, onDrop }: DropProps & { children: ReactNode }) {
  return (
    <section aria-label={SAY().pinned} data-board-pinned="" onDragOver={onDragOver} onDrop={onDrop}
      className={cn("flex min-h-16 flex-none flex-col gap-2 rounded-xl border bg-muted/30 px-3 py-2", hot && HOT)}>
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Pin aria-hidden className="size-3.5" />{SAY().pinned}<span className="font-normal">{SAY().dropToPin}</span></p>
      <div data-board-list="" className="relative flex gap-2 overflow-x-auto pb-1">{children}</div>
    </section>
  );
}

/** One tag (or Untagged): its colour on top, a header with the count, and its own vertical list of cards. */
export function BoardColumnView({ column, count, children, onAdd, adding, hot, onDragOver, onDrop }: DropProps & { column: BoardColumn; /** Cards after the drop, while one is dragged. */ count: number; children: ReactNode; /** The header "+"; absent: no button. */ onAdd?: () => void; /** The picker open under the header. */ adding?: ReactNode }) {
  const tag = column.tag;
  return (
    <section aria-label={column.name} data-tag-drop={column.id ?? ""} style={bgStyle(tag?.bg)} onDragOver={onDragOver} onDrop={onDrop}
      className={cn("flex min-h-0 w-64 flex-none flex-col overflow-hidden rounded-xl border bg-muted/30", tag?.bg && BG_CLASS, hot && HOT)}>
      <span aria-hidden className={cn("h-1 flex-none", tag ? SWATCH[tag.color] : "bg-muted")} />
      <header className="flex h-10 flex-none items-center gap-2 px-3">
        <Tag aria-hidden className="size-3.5 flex-none text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{column.name}</h3>
        <span className="flex-none rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{count}</span>
        {onAdd && (
          <button type="button" onClick={onAdd} aria-label={SAY().addTo(column.name)} aria-expanded={adding ? true : undefined} title={SAY().add}
            className="flex size-6 flex-none items-center justify-center rounded-md hover:bg-surface-hover max-sm:size-11"><Plus aria-hidden className="size-3.5" /></button>
        )}
      </header>
      {adding}
      <div data-board-list="" className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pb-2">{children}</div>
    </section>
  );
}
