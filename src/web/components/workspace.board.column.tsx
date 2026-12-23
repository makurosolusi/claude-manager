import { useState, type DragEvent, type ReactNode } from "react";
import { Folder, Pin, Plus, Tag } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";
import { BG_CLASS, bgStyle } from "@/components/workspace.projects.tagdrop.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { ageOf, sessionLine, type BoardColumn } from "@/lib/workspace.board.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";

// The pieces of the Workspace board: the pinned strip, a tag column and a project card. All are drop targets while a
// project is being dragged; the board owns what a drop does.

const SAY = words(
  { pinned: "Pinned", dropToPin: "— Drop here to pin without changing status", addTo: (column: string) => `Add a project to ${column}`, add: "Add a project" },
  { pinned: "Disematkan", dropToPin: "— Taruh di sini untuk menyematkan tanpa mengubah status", addTo: (column) => `Tambah proyek ke ${column}`, add: "Tambah proyek" },
);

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

interface CardProps { node: ProjectNode; now: number; selected: boolean; compact?: boolean; onOpen: (id: string) => void; onDragStart: (id: string) => void; onDragEnd: () => void; editable: boolean }

export function BoardCard({ node, now, selected, compact, onOpen, onDragStart, onDragEnd, editable }: CardProps) {
  const id = node.root.id;
  const line = sessionLine(node);
  const age = ageOf(node, now);
  return (
    <div role="button" tabIndex={0} draggable={editable} data-board-card={id} title={node.root.path_display}
      onClick={() => onOpen(id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(id); } }}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; onDragStart(id); }} onDragEnd={onDragEnd}
      className={cn("flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border bg-card px-2.5 py-2 text-left text-sm shadow-xs hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring", selected && "border-primary", compact && "w-56 flex-none")}>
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

/** The wide dashed strip across the top: a drop here pins the project and leaves its tag alone. */
export function PinnedStrip({ children, ...drop }: DropProps & { children: ReactNode }) {
  const { hot, props } = useDropTarget(drop);
  return (
    <section aria-label={SAY().pinned} data-board-pinned="" {...props}
      className={cn("flex min-h-16 flex-none flex-col gap-2 rounded-xl border-2 border-dashed px-3 py-2 motion-safe:transition-colors", hot ? "border-primary bg-primary/10" : drop.active ? "border-primary/60" : "border-border")}>
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Pin aria-hidden className="size-3.5" />{SAY().pinned}<span className="font-normal">{SAY().dropToPin}</span></p>
      <div className="flex gap-2 overflow-x-auto pb-1">{children}</div>
    </section>
  );
}

/** One tag (or Untagged): its colour on top, a header with the count, and its own vertical list of cards. */
export function BoardColumnView({ column, children, onAdd, adding, ...drop }: DropProps & { column: BoardColumn; children: ReactNode; /** The header "+"; absent: no button. */ onAdd?: () => void; /** The picker open under the header. */ adding?: ReactNode }) {
  const { hot, props } = useDropTarget(drop);
  const tag = column.tag;
  return (
    <section aria-label={column.name} data-tag-drop={column.id ?? ""} style={bgStyle(tag?.bg)} {...props}
      className={cn("flex min-h-0 w-64 flex-none flex-col overflow-hidden rounded-xl border bg-muted/30 motion-safe:transition-shadow", tag?.bg && BG_CLASS, hot && "border-primary ring-2 ring-primary/60")}>
      <span aria-hidden className={cn("h-1 flex-none", tag ? SWATCH[tag.color] : "border-t-2 border-dashed border-muted-foreground/60")} />
      <header className="flex h-10 flex-none items-center gap-2 px-3">
        <Tag aria-hidden className="size-3.5 flex-none text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{column.name}</h3>
        <span className="flex-none rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{column.projects.length}</span>
        {onAdd && (
          <button type="button" onClick={onAdd} aria-label={SAY().addTo(column.name)} aria-expanded={adding ? true : undefined} title={SAY().add}
            className="flex size-6 flex-none items-center justify-center rounded-md hover:bg-surface-hover max-sm:size-11"><Plus aria-hidden className="size-3.5" /></button>
        )}
      </header>
      {adding}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pb-2">{children}</div>
    </section>
  );
}
