import { useRef, useState, type DragEvent } from "react";
import type { CardReorder } from "@/components/workspace.dock.cards.tsx";
import { scrollParent, useDragAutoScroll } from "@/lib/drag.autoscroll.ts";
import { moveCard, readOrder, writeOrder, isDefaultOrder } from "@/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, type DockCardId } from "@/lib/workspace.layout.ts";

const DRAG_TYPE = "application/x-cm-dock-card";

/** The Activity panel's card order: persisted, movable by drag or ↑/↓ among the cards that are shown, and resettable. */
export function useDockOrder() {
  const [order, setOrder] = useState<DockCardId[]>(readOrder);
  const [dragging, setDragging] = useState<DockCardId | null>(null);
  const [over, setOver] = useState<DockCardId | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  useDragAutoScroll(scroller, dragging !== null);
  const commit = (next: DockCardId[]) => { setOrder(next); writeOrder(next); };
  const end = () => { setDragging(null); setOver(null); };

  /** Props for the card `id`; `shown` is the cards on screen in order (a hidden card never counts as a neighbour). */
  const reorderFor = (id: DockCardId, shown: readonly DockCardId[]): CardReorder => ({
    over: over === id && dragging !== null && dragging !== id,
    onMove: (delta) => {
      const at = shown.indexOf(id);
      const next = shown[at + delta];
      if (next) commit(delta < 0 ? moveCard(order, id, { before: next }) : moveCard(order, next, { before: id }));
    },
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG_TYPE, id); e.dataTransfer.effectAllowed = "move"; scroller.current = scrollParent(e.currentTarget as HTMLElement); setDragging(id); },
    onDragEnd: end,
    onDragOver: (e: DragEvent) => { if (!dragging) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(id); },
    onDrop: (e: DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      if (dragging !== id) commit(moveCard(order, dragging, order.indexOf(dragging) < order.indexOf(id) ? { after: id } : { before: id })); // lands where the card it was dropped on was
      end();
    },
  });
  const reset = () => { commit([...DOCK_CARD_IDS]); end(); };
  return { order, reorderFor, reset, changed: !isDefaultOrder(order) };
}
