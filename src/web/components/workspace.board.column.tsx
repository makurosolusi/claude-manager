import { useState, type DragEvent, type ReactNode } from "react";
import { Pin, Plus } from "lucide-react";
import { Pager, usePager } from "@/components/pager.tsx";
import { StateBadge } from "@/components/state.badge.tsx";
import { STATUS_LOOK } from "@/components/workspace.board.card.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { cn } from "@/lib/cn.ts";
import type { BoardColumn } from "@/lib/workspace.board.ts";
import type { BoardStatus, CardFacts } from "@/lib/workspace.board.status.ts";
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

// The columns of the Workspace board: a status column (nothing to drop on), a tag column and the pinned strip, both drop
// targets while a project is dragged; the board owns what a drop does.

/** Ready and Quiet cards on a page; Needs you and Working are never cut. */
export const BOARD_PAGE = 8;

export interface DropProps { active: boolean; onDrop: () => void }

/** Wires a box as a drop target: accepts only while a project is dragged and reports whether it is under the pointer. */
function useDropTarget({ active, onDrop }: DropProps) {
  const [hot, setHot] = useState(false);
  return {
    hot,
    props: {
      onDragOver: (e: DragEvent) => { if (!active) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; setHot(true); },
      onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHot(false); },
      onDrop: (e: DragEvent) => { if (!active) return; e.preventDefault(); setHot(false); onDrop(); },
    },
  };
}

const COLUMN = "flex min-w-0 flex-col gap-2 rounded-xl bg-card p-2";
const HEADING = "sticky top-0 z-20 flex h-9 flex-none items-center gap-2 bg-card px-1 max-sm:min-h-11";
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

/** The strip across the top of the Tag view: a drop here pins the project and leaves its tag alone. */
export function PinnedStrip({ children, ...drop }: DropProps & { children: ReactNode }) {
  const { hot, props } = useDropTarget(drop);
  return (
    <section aria-label={SAY().pinned} data-board-pinned="" data-board-column="pinned" {...props}
      className={cn("flex flex-none flex-col gap-2 rounded-xl bg-card px-3 py-2.5 outline-2 outline-transparent motion-safe:transition-colors", drop.active && "outline-dashed outline-primary/60", hot && "bg-primary/10 outline-primary")}>
      <p className="flex flex-wrap items-center gap-x-2 text-xs font-medium text-muted-foreground">
        <Pin aria-hidden className="size-3.5" />{SAY().pinned}{drop.active && <span className="font-normal">{SAY().dropToPin}</span>}
      </p>
      <div className="flex gap-2 overflow-x-auto pb-0.5">{children}</div>
    </section>
  );
}

/** One tag (or Untagged): its colour as a dot, a header with the count, and its cards. */
export function BoardColumnView({ column, children, onAdd, adding, ...drop }: DropProps & { column: BoardColumn; children: ReactNode; /** The header "+"; absent: no button. */ onAdd?: () => void; /** The picker open under the header. */ adding?: ReactNode }) {
  const { hot, props } = useDropTarget(drop);
  const tag = column.tag;
  return (
    <section aria-label={column.name} data-tag-drop={column.id ?? ""} data-board-column={column.id ?? ""} {...props}
      className={cn(COLUMN, "self-stretch outline-2 outline-transparent motion-safe:transition-[outline-color]", drop.active && "outline-dashed outline-border", hot && "bg-primary/10 outline-primary")}>
      <header className={HEADING}>
        <span aria-hidden className={cn("size-2.5 flex-none rounded-full", tag ? SWATCH[tag.color] : "bg-muted-foreground/40")} />
        <h3 className="min-w-0 truncate text-sm font-semibold">{column.name}</h3>
        {column.projects.length > 0 && <span className={COUNT}>{column.projects.length}</span>}
        {onAdd && (
          <button type="button" onClick={onAdd} aria-label={SAY().addTo(column.name)} aria-expanded={adding ? true : undefined} title={SAY().add}
            className="ml-auto flex size-7 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:size-11"><Plus aria-hidden className="size-4" /></button>
        )}
      </header>
      {adding}
      {children}
    </section>
  );
}
