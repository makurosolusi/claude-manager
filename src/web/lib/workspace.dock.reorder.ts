import { useRef, useState, type DragEvent } from "react";
import type { CardReorder } from "@/components/workspace.dock.cards.tsx";
import { scrollParent, useDragAutoScroll } from "@/lib/drag.autoscroll.ts";
import { DOCK_PAIR, isDefaultOrder, moveBlock, pairUp, readHidden, readKept, readOrder, setShown, writeHidden, writeKept, writeOrder } from "@/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, dockTitles, type DockCardId, type DockItemId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const DRAG_TYPE = "application/x-cm-dock-card";

const SAY = words(
  { moved: (title: string, at: number, of: number) => `${title} moved to position ${at} of ${of}` },
  { moved: (title, at, of) => `${title} dipindah ke posisi ${at} dari ${of}` },
);

/** What a screen reader hears after a move: "Images moved to position 2 of 4". */
export const movedText = (id: DockCardId, order: readonly DockCardId[], among: readonly DockCardId[]): string => {
  const row = order.filter((x) => among.includes(x));
  return SAY().moved(dockTitles()[id], row.indexOf(id) + 1, row.length);
};

/**
 * The Overview's widgets: their order (movable by drag or ↑/↓), the hidden ones and the ones the owner turned on or moved himself
 * (`kept`: nobody suggests hiding them), all persisted and reset together. `said`: the last move, for screen readers.
 */
export function useDockOrder() {
  const [order, setOrder] = useState<DockCardId[]>(() => pairUp(readOrder()));
  const [hidden, setHidden] = useState<DockItemId[]>(readHidden);
  const [kept, setKept] = useState<DockCardId[]>(readKept);
  const [said, setSaid] = useState("");
  const [dragging, setDragging] = useState<DockCardId | null>(null);
  const [over, setOver] = useState<DockCardId | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  useDragAutoScroll(scroller, dragging !== null);
  const commit = (next: DockCardId[]) => { setOrder(next); writeOrder(next); };
  const keep = (ids: readonly DockItemId[], on: (id: DockCardId) => boolean) => { const next = DOCK_CARD_IDS.filter((x) => (ids.includes(x) ? on(x) : kept.includes(x))); setKept(next); writeKept(next); };
  const end = () => { setDragging(null); setOver(null); };
  /** The owner moved `id`: the order is saved, said aloud among the cards he sees, and the card stays from now on. */
  const place = (id: DockCardId, next: DockCardId[], among: readonly DockCardId[]) => {
    if (!hidden.includes(id)) keep([id], () => true); // first: an older install's kept cards are read from its old order
    commit(next);
    setSaid(movedText(id, next, among));
  };
  /** Moves `id` one step past its neighbour in `among` (the cards of its own weight, or every widget Customize lists); the ends stay put. */
  const step = (id: DockCardId, delta: -1 | 1, among: readonly DockCardId[]) => {
    // The pair is one step: its second card is no neighbour of its own.
    const [first, second] = among.filter((x) => DOCK_PAIR.includes(x));
    const row = second ? among.filter((x) => x !== second) : among;
    const from = id === second ? first! : id;
    const next = row[row.indexOf(from) + delta];
    if (next) place(from, moveBlock(order, from, delta < 0 ? { before: next } : { after: next }), among);
  };
  /**
   * Shows (`on`) or hides the widgets `ids`. `stay`: which of them are kept afterwards; an Undo passes what was kept before,
   * so it puts them back as they were and is no choice of his.
   */
  const show = (ids: DockItemId | readonly DockItemId[], on: boolean, stay: boolean | readonly DockItemId[] = on) => {
    const list = typeof ids === "string" ? [ids] : ids;
    const next = list.reduce<readonly DockItemId[]>((h, id) => setShown(h, id, on), hidden) as DockItemId[];
    keep(list, (id) => (typeof stay === "boolean" ? stay : stay.includes(id)));
    setHidden(next);
    writeHidden(next);
  };

  /** Props for the card `id`; `shown` is the cards on screen in order (a hidden card never counts as a neighbour). */
  const reorderFor = (id: DockCardId, shown: readonly DockCardId[]): CardReorder => ({
    over: over === id && dragging !== null && dragging !== id,
    onMove: (delta) => step(id, delta, shown),
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG_TYPE, id); e.dataTransfer.effectAllowed = "move"; scroller.current = scrollParent(e.currentTarget as HTMLElement); setDragging(id); },
    onDragEnd: end,
    onDragOver: (e: DragEvent) => { if (!dragging) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(id); },
    onDrop: (e: DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      if (dragging !== id) place(dragging, moveBlock(order, dragging, order.indexOf(dragging) < order.indexOf(id) ? { after: id } : { before: id }), shown); // lands where the card it was dropped on was
      end();
    },
  });
  /** Reset to default: the default order, the default widgets, and none kept. */
  const reset = () => { commit([...DOCK_CARD_IDS]); setKept([]); writeKept([]); setHidden([]); writeHidden([]); end(); };
  return { order, hidden, kept, said, reorderFor, step, show, reset, changed: !isDefaultOrder(order) || kept.length > 0 || hidden.length > 0 };
}
