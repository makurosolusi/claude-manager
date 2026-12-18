import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn.ts";
import { Z } from "@/lib/layers.ts";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { setGroup, type Edit, type SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";

// While a project is dragged: the owner's tags as drop-target cards in a column to the right of the sidebar. A drop on a card
// assigns the project through the same edit as "Move to group…" (setGroup); a drop elsewhere, Escape or a cancel removes it.

/** Soft tag background as an inline custom property, so light and dark each pick their own strength in CSS. */
export const bgStyle = (bg: string | undefined): CSSProperties | undefined => (bg ? ({ "--tag-bg": bg } as CSSProperties) : undefined);
/** Class that paints `--tag-bg` as a tint that reads in both themes. */
export const BG_CLASS = "bg-[color-mix(in_srgb,var(--tag-bg)_60%,transparent)] dark:bg-[color-mix(in_srgb,var(--tag-bg)_22%,transparent)]";

/** What a drop on a tag card does: moves the project into the tag (null = Ungrouped) through the existing assign edit. */
export function dropOnTag(apply: (edit: Edit) => void, project: string, group: string | null): void {
  apply(setGroup(project, group));
}

interface Props { groups: readonly SidebarGroup[]; anchor: HTMLElement | null; onDrop: (group: string | null) => void; onCancel: () => void }

function TagCard({ id, name, swatch, bg, onDrop }: { id: string | null; name: string; swatch?: string; bg?: string; onDrop: (g: string | null) => void }) {
  const [hot, setHot] = useState(false);
  return (
    <div data-tag-drop={id ?? ""} style={bgStyle(bg)}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setHot(true); }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => { e.preventDefault(); setHot(false); onDrop(id); }}
      className={cn("flex h-11 items-center gap-2 rounded-lg border bg-popover px-3 text-sm font-medium shadow-md motion-safe:transition-transform", bg && BG_CLASS, hot && "scale-[1.03] border-primary ring-2 ring-primary/60")}>
      {swatch ? <span aria-hidden className={cn("size-2.5 flex-none rounded-full", swatch)} /> : <span aria-hidden className="size-2.5 flex-none rounded-full border border-dashed border-muted-foreground" />}
      <span className="min-w-0 truncate">{name}</span>
    </div>
  );
}

/** The overlay column: every tag plus Ungrouped. Portalled to the page so the list's scroll box cannot clip it. */
export function TagDropOverlay({ groups, anchor, onDrop, onCancel }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);
  if (typeof document === "undefined") return null;
  const r = anchor?.getBoundingClientRect();
  return createPortal(
    <div aria-hidden data-tag-overlay="" style={{ left: (r?.right ?? 0) + 8, top: Math.max(r?.top ?? 0, 8) }} className={`fixed ${Z.toast} flex max-h-[80vh] w-56 flex-col gap-2 overflow-y-auto`}>
      {groups.map((g) => <TagCard key={g.id} id={g.id} name={g.name} swatch={SWATCH[g.color]} bg={g.bg} onDrop={onDrop} />)}
      <TagCard id={null} name="Ungrouped" onDrop={onDrop} />
    </div>,
    document.body,
  );
}
