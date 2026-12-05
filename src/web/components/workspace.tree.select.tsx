import { useRef, type Ref } from "react";
import { AtSign, Copy, Trash2, X } from "lucide-react";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import type { TreeItem } from "@/lib/workspace.files.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const ACTION = `inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] hover:bg-accent max-sm:h-11 ${FOCUS}`;
/** How long a touch press is held before it starts selection mode, in ms. */
const LONG_PRESS_MS = 450;
/** Icons shown in the drag image before the count says the rest. */
const PREVIEW_ICONS = 3;

/** "N selected" and what can be done with them: Mention in chat, Copy paths, Delete, Clear. */
export function SelectionBar({ count, onMention, onCopy, onDelete, onClear }: { count: number; onMention: () => void; onCopy: () => void; onDelete: () => void; onClear: () => void }) {
  return (
    <div role="toolbar" aria-label="Selected files" className="flex flex-none flex-wrap items-center gap-0.5 border-b bg-primary/5 px-1.5 py-1">
      <span role="status" className="mr-auto px-1 text-[13px] font-medium tabular-nums">{count} selected</span>
      <button type="button" className={ACTION} disabled={count === 0} onClick={onMention}><AtSign aria-hidden className="size-3.5" />Mention in chat</button>
      <button type="button" className={ACTION} disabled={count === 0} onClick={onCopy}><Copy aria-hidden className="size-3.5" />Copy paths</button>
      <button type="button" className={`${ACTION} text-tone-danger-fg`} disabled={count === 0} onClick={onDelete}><Trash2 aria-hidden className="size-3.5" />Delete</button>
      <button type="button" aria-label="Clear selection" title="Clear selection (Esc)" className={`${ACTION} px-1.5`} onClick={onClear}><X aria-hidden className="size-3.5" /></button>
    </div>
  );
}

/** The drag image: the first icons and "3 items" (or the one name). Kept off screen; setDragImage snapshots it. */
export function DragPreview({ items, ref }: { items: readonly TreeItem[]; ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} aria-hidden className="pointer-events-none fixed top-0 -left-[9999px] flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-[13px] font-medium text-foreground shadow-md">
      <span className="flex -space-x-1.5">{items.slice(0, PREVIEW_ICONS).map((i) => <span key={i.path} className="rounded bg-card p-0.5"><FileIcon name={i.name} kind={i.kind} /></span>)}</span>
      {items.length === 1 ? items[0]!.name : `${items.length} items`}
    </div>
  );
}

/** Touch long-press on a row: `onLong(key)` after LONG_PRESS_MS; `consume()` is true once for the click that ends such a press. */
export function useLongPress(onLong: (key: string) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const fire = (key: string) => { cancel(); if (!fired.current) { fired.current = true; onLong(key); } };
  return {
    bind: (key: string) => ({
      onPointerDown: (e: React.PointerEvent) => { if (e.pointerType !== "touch") return; fired.current = false; cancel(); timer.current = setTimeout(() => fire(key), LONG_PRESS_MS); },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
    }),
    /** A touch context menu (Android long-press) starts selection instead of the menu; the kebab still opens it. */
    fire,
    consume: () => { const f = fired.current; fired.current = false; return f; },
  };
}
