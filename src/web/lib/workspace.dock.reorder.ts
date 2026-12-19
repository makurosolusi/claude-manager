import { useRef, useState, type DragEvent } from "react";
import type { CardReorder } from "@/components/workspace.dock.cards.tsx";
import { scrollParent, useDragAutoScroll } from "@/lib/drag.autoscroll.ts";
import { defaultHidden, moveCard, readHidden, readOrder, setShown, writeHidden, writeOrder, isDefaultOrder } from "@/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, type DockCardId } from "@/lib/workspace.layout.ts";

const DRAG_TYPE = "application/x-cm-dock-card";

/** The Overview's widgets: their order (movable by drag or ↑/↓) and the hidden ones, both persisted and resettable together. */
export function useDockOrder() {
  const [order, setOrder] = useState<DockCardId[]>(readOrder);
  const [hidden, setHidden] = useState<DockCardId[]>(readHidden);
  const [dragging, setDragging] = useState<DockCardId | null>(null);
  const [over, setOver] = useState<DockCardId | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  useDragAutoScroll(scroller, dragging !== null);
  const commit = (next: DockCardId[]) => { setOrder(next); writeOrder(next); };
  const end = () => { setDragging(null); setOver(null); };
  /** Moves `id` one step among `among` (the widgets on screen, or every widget Customize lists); the ends stay put. */
  const step = (id: DockCardId, delta: -1 | 1, among: readonly DockCardId[]) => {
    const next = among[among.indexOf(id) + delta];
    if (next) commit(delta < 0 ? moveCard(order, id, { before: next }) : moveCard(order, next, { before: id }));
  };
  /** Shows (`on`) or hides the widget `id`. */
  const show = (id: DockCardId, on: boolean) => { const next = setShown(hidden, id, on); setHidden(next); writeHidden(next); };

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
      if (dragging !== id) commit(moveCard(order, dragging, order.indexOf(dragging) < order.indexOf(id) ? { after: id } : { before: id })); // lands where the card it was dropped on was
      end();
    },
  });
  /** Reset to default: the default order and every widget shown. */
  const reset = () => { commit([...DOCK_CARD_IDS]); const h = defaultHidden(); setHidden(h); writeHidden(h); end(); };
  return { order, hidden, reorderFor, step, show, reset, changed: !isDefaultOrder(order) || hidden.join() !== defaultHidden().join() };
}
