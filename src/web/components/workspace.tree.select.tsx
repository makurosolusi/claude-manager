import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type Ref } from "react";
import { flushSync } from "react-dom";
import { AtSign, Copy, Trash2, X } from "lucide-react";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import type { TreeItem } from "@/lib/workspace.files.ts";
import { canDragMentions, setMentionDrag, type Mention } from "@/lib/workspace.mention.ts";
import { clickSelect, EMPTY_SELECTION, extendTo, pruneUnder, selectAll, toggleKey, visibleSelected, type Selection } from "@/lib/workspace.selection.ts";
import type { Row } from "@/lib/workspace.tree.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const FOCUS = "focus-ring-inset";
const ACTION = `inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] hover:bg-accent max-sm:h-11 ${FOCUS}`;
/** How long a touch press is held before it starts selection mode, in ms. */
const LONG_PRESS_MS = 450;
/** Icons shown in the drag image before the count says the rest. */
const PREVIEW_ICONS = 3;

const SAY = words(
  {
    region: "Selected files", selected: (n: number) => `${n} selected`, mention: "Mention in chat", copy: "Copy paths", del: "Delete",
    clear: "Clear selection", clearTip: "Clear selection (Esc)", items: (n: number) => `${n} items`,
  },
  {
    region: "File terpilih", selected: (n) => `${fmtInt(n)} dipilih`, mention: "Sebut di chat", copy: "Salin path", del: "Hapus",
    clear: "Kosongkan pilihan", clearTip: "Kosongkan pilihan (Esc)", items: (n) => `${fmtInt(n)} item`,
  },
);

/** "N selected" and what can be done with them: Mention in chat, Copy paths, Delete, Clear. */
export function SelectionBar({ count, onMention, onCopy, onDelete, onClear }: { count: number; onMention: () => void; onCopy: () => void; onDelete: () => void; onClear: () => void }) {
  const t = SAY();
  return (
    <div role="toolbar" aria-label={t.region} className="flex flex-none flex-wrap items-center gap-0.5 border-b bg-primary/5 px-1.5 py-1">
      <span role="status" className="mr-auto px-1 text-[13px] font-medium tabular-nums">{t.selected(count)}</span>
      <button type="button" className={ACTION} disabled={count === 0} onClick={onMention}><AtSign aria-hidden className="size-3.5" />{t.mention}</button>
      <button type="button" className={ACTION} disabled={count === 0} onClick={onCopy}><Copy aria-hidden className="size-3.5" />{t.copy}</button>
      <button type="button" className={`${ACTION} text-tone-danger-fg`} disabled={count === 0} onClick={onDelete}><Trash2 aria-hidden className="size-3.5" />{t.del}</button>
      <button type="button" aria-label={t.clear} title={t.clearTip}className={`${ACTION} px-1.5`} onClick={onClear}><X aria-hidden className="size-3.5" /></button>
    </div>
  );
}

/** The drag image: the first icons and "3 items" (or the one name). Kept off screen; setDragImage snapshots it. */
export function DragPreview({ items, ref }: { items: readonly TreeItem[]; ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} aria-hidden className="pointer-events-none fixed top-0 -left-[9999px] flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-[13px] font-medium text-foreground shadow-md">
      <span className="flex -space-x-1.5">{items.slice(0, PREVIEW_ICONS).map((i) => <span key={i.path} className="rounded bg-card p-0.5"><FileIcon name={i.name} kind={i.kind} /></span>)}</span>
      {items.length === 1 ? items[0]!.name : SAY().items(items.length)}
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

const mentionOf = (i: TreeItem): Mention => ({ path: i.path, kind: i.kind === "dir" ? "dir" : "file" });

/**
 * Multi-select and dragging of the tree's rows (VS Code semantics): click selects one, ⌘/Ctrl-click toggles, Shift-click takes a
 * range, ⌘A all, Esc clears; on touch a long-press starts selection mode where taps toggle. `rows` is what the tree shows now.
 */
export function useTreeSelection(rows: readonly Row[]) {
  const [sel, setSel] = useState<Selection>(EMPTY_SELECTION);
  const [selectMode, setSelectMode] = useState(false);
  const [dragging, setDragging] = useState<TreeItem[]>([]);
  const preview = useRef<HTMLDivElement>(null);
  // Selectable rows in visible order; links out of the project ("blocked") are never selected, mentioned or dragged.
  const byKey = useMemo(() => new Map(rows.flatMap((r) => (r.type === "item" && r.item.kind !== "blocked" ? [[r.item.path, r.item] as const] : []))), [rows]);
  const order = [...byKey.keys()];
  const selected = visibleSelected(sel, order).map((k) => byKey.get(k)!);
  // An emptied selection (last item toggled off, deleted or renamed) leaves selection mode.
  useEffect(() => { if (selectMode && sel.keys.size === 0) setSelectMode(false); }, [selectMode, sel]);
  const clear = () => { setSel(EMPTY_SELECTION); setSelectMode(false); };
  // Long-press starts selection mode with just that row (a plain tap's earlier pick is dropped); in the mode it adds the row.
  const press = useLongPress((key) => { setSel((s) => (selectMode ? (s.keys.has(key) ? s : toggleKey(s, key)) : clickSelect(s, order, key))); setSelectMode(true); });
  const draggable = canDragMentions();

  /** Props of an item row. \`activate\` opens or expands it; \`menu\` opens its context menu (not on touch, where it selects). */
  const rowProps = (item: TreeItem, activate: () => void, menu: (e: MouseEvent) => void) => {
    const key = item.path;
    if (item.kind === "blocked") return { onClick: activate };
    return {
      ...press.bind(key),
      draggable,
      // A row drag carries the whole selection when the row is in it, else just that row; internal drags never upload.
      onDragStart: (e: DragEvent) => {
        const items = sel.keys.has(key) ? selected : [item];
        flushSync(() => setDragging(items));
        setMentionDrag(e.dataTransfer, items.map(mentionOf));
        if (preview.current) e.dataTransfer.setDragImage(preview.current, 12, 12);
      },
      onDragEnd: () => setDragging([]),
      onClick: (e: MouseEvent) => {
        if (press.consume()) return;
        if (selectMode) { setSel((s) => toggleKey(s, key)); return; }
        const mods = { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey };
        setSel((s) => clickSelect(s, order, key, mods));
        if (!mods.toggle && !mods.range) activate();
      },
      onContextMenu: (e: MouseEvent) => { e.preventDefault(); if ((e.nativeEvent as PointerEvent).pointerType === "touch") press.fire(key); else menu(e); },
    };
  };

  /** ⌘A and Esc on the tree; true when the key was used. */
  const onKey = (e: KeyboardEvent): boolean => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "a") { e.preventDefault(); setSel(selectAll(order)); return true; }
    if (e.key === "Escape" && (sel.keys.size > 0 || selectMode)) { e.preventDefault(); clear(); return true; }
    return false;
  };

  return {
    sel, selectMode, selected, byKey, rowProps, onKey, clear,
    /** Space: toggles \`key\`. */
    toggle: (key: string) => setSel((s) => toggleKey(s, key)),
    /** Shift+↑/↓ from the row at \`from\` onto \`to\`. */
    extend: (from: string, to: string) => { if (byKey.has(to)) setSel((s) => extendTo(s, order, from, to)); },
    /** After \`path\` was deleted: it and everything inside leave the selection. */
    prune: (path: string) => setSel((s) => pruneUnder(s, path)),
    /** The selection as mentions, for the bar's "Mention in chat". */
    mentions: () => selected.map(mentionOf),
    preview: <DragPreview ref={preview} items={dragging} />,
  };
}
