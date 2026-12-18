import { DOCK_CARD_IDS, type DockCardId } from "@/lib/workspace.layout.ts";

/** localStorage key of the Activity panel's card order (comma-separated card ids). */
export const DOCK_ORDER_KEY = "cm-workspace-dock-order";

/** The saved order first (known, unique ids only), then every other card in its default place: a card added later appends at the end. */
export function orderCards(saved: readonly string[], all: readonly DockCardId[] = DOCK_CARD_IDS): DockCardId[] {
  const known = new Set<string>(all);
  const first = [...new Set(saved)].filter((id): id is DockCardId => known.has(id));
  return [...first, ...all.filter((id) => !first.includes(id))];
}

/** Moves a card one step (-1 up, 1 down), or before/after another card; an unknown card or target leaves the order as it is. */
export function moveCard(order: readonly DockCardId[], id: DockCardId, to: -1 | 1 | { before: DockCardId } | { after: DockCardId }): DockCardId[] {
  const from = order.indexOf(id);
  if (from < 0) return [...order];
  const rest = order.filter((x) => x !== id);
  const ref = typeof to === "number" ? -1 : rest.indexOf("before" in to ? to.before : to.after);
  const at = typeof to === "number" ? Math.max(0, Math.min(rest.length, from + to)) : ref < 0 ? -1 : "before" in to ? ref : ref + 1;
  if (at < 0) return [...order];
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

export const isDefaultOrder = (order: readonly DockCardId[]) => order.every((id, i) => id === DOCK_CARD_IDS[i]);

export function readOrder(): DockCardId[] {
  try { return orderCards((localStorage.getItem(DOCK_ORDER_KEY) ?? "").split(",")); } catch { return [...DOCK_CARD_IDS]; } // storage blocked: the default order
}

/** Saves the order; the default order removes the key. */
export function writeOrder(order: readonly DockCardId[]): void {
  try {
    if (isDefaultOrder(order)) localStorage.removeItem(DOCK_ORDER_KEY);
    else localStorage.setItem(DOCK_ORDER_KEY, order.join(","));
  } catch { /* storage blocked: the order holds for this page view */ }
}
