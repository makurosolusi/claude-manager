import { useRef, useState, type DragEvent } from "react";
import type { CardReorder } from "@/components/workspace.dock.cards.tsx";
import { scrollParent, useDragAutoScroll } from "@/lib/drag.autoscroll.ts";
import { asDrawn, isDefaultOrder, moveCard, readHidden, readKept, readOrder, readPlaced, setShown, writeHidden, writeKept, writeOrder, writePlaced } from "@/lib/workspace.dock.order.ts";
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
  const [order, setOrder] = useState<DockCardId[]>(readOrder);
  const [hidden, setHidden] = useState<DockItemId[]>(readHidden);
  const [kept, setKept] = useState<DockCardId[]>(readKept);
  const [placed, setPlaced] = useState(readPlaced);
  const [said, setSaid] = useState("");
  const [dragging, setDragging] = useState<DockCardId | null>(null);
  const [over, setOver] = useState<DockCardId | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  useDragAutoScroll(scroller, dragging !== null);
  const commit = (next: DockCardId[]) => { setOrder(next); writeOrder(next); };
  const keep = (id: DockItemId, on: boolean) => { const next = DOCK_CARD_IDS.filter((x) => (x === id ? on : kept.includes(x))); setKept(next); writeKept(next); };
  const end = () => { setDragging(null); setOver(null); };
  /** The owner moved `id`: the order is saved, said aloud among the cards he sees, and the card stays from now on. */
  const place = (id: DockCardId, next: DockCardId[], among: readonly DockCardId[]) => {
    if (!hidden.includes(id)) keep(id, true); // first: an older install's kept cards are read from its old order
    commit(next);
    setPlaced(true);
    writePlaced(true);
    setSaid(movedText(id, next, among));
  };
  /**
   * The order with `id` before or after `ref`, starting from what he sees. Between two drawn cards only drawn cards change places,
   * so a card not on screen keeps its position.
   */
  const moved = (id: DockCardId, ref: DockCardId, before: boolean, drawn: readonly DockCardId[]) => {
    const to = before ? { before: ref } : { after: ref };
    return drawn.includes(id) && drawn.includes(ref) ? asDrawn(order, moveCard(drawn, id, to)) : moveCard(asDrawn(order, drawn), id, to);
  };
  /** Moves `id` one step past its neighbour in `among` (the cards on screen, or every widget Customize lists); the ends stay put. */
  const step = (id: DockCardId, delta: -1 | 1, among: readonly DockCardId[], drawn: readonly DockCardId[]) => {
    const next = among[among.indexOf(id) + delta];
    if (next) place(id, moved(id, next, delta < 0, drawn), drawn.includes(id) ? drawn : among);
  };
  /**
   * Shows (`on`) or hides the widget `id`. `stay`: whether it is kept afterwards; an Undo passes what was kept before,
   * so it puts it back as it was and is no choice of his.
   */
  const show = (id: DockItemId, on: boolean, stay = on) => {
    const next = setShown(hidden, id, on);
    keep(id, stay);
    setHidden(next);
    writeHidden(next);
  };

  /** Props for the card `id`; `drawn` is the cards on screen in order (a hidden card never counts as a neighbour). */
  const reorderFor = (id: DockCardId, drawn: readonly DockCardId[]): CardReorder => ({
    over: over === id && dragging !== null && dragging !== id,
    first: drawn[0] === id,
    last: drawn.at(-1) === id,
    onMove: (delta) => step(id, delta, drawn, drawn),
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG_TYPE, id); e.dataTransfer.effectAllowed = "move"; scroller.current = scrollParent(e.currentTarget as HTMLElement); setDragging(id); },
    onDragEnd: end,
    onDragOver: (e: DragEvent) => { if (!dragging) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(id); },
    onDrop: (e: DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      if (dragging !== id) place(dragging, moved(dragging, id, drawn.indexOf(dragging) > drawn.indexOf(id), drawn), drawn); // lands where the card it was dropped on was
      end();
    },
  });
  /** Reset to default: the default order, the default widgets, and none kept. */
  const reset = () => { commit([...DOCK_CARD_IDS]); setPlaced(false); writePlaced(false); setKept([]); writeKept([]); setHidden([]); writeHidden([]); end(); };
  return { order, placed, hidden, kept, said, reorderFor, step, show, reset, changed: placed || !isDefaultOrder(order) || kept.length > 0 || hidden.length > 0 };
}
