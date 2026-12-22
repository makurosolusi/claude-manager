import { DOCK_CARD_IDS, DOCK_OPT_IN, notifyDockPrefs, type DockCardId } from "@/lib/workspace.layout.ts";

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

/** localStorage key of the widgets the owner hid in Customize widgets (comma-separated card ids). */
export const DOCK_HIDDEN_KEY = "cm-workspace-dock-hidden";

/** The hidden widgets: known, unique ids in registry order (an id a later version dropped is ignored). */
export function parseHidden(saved: readonly string[], all: readonly DockCardId[] = DOCK_CARD_IDS): DockCardId[] {
  return all.filter((id) => saved.includes(id));
}

/** `hidden` with `id` shown again (`show`) or hidden; the result keeps registry order. */
export function setShown(hidden: readonly DockCardId[], id: DockCardId, show: boolean): DockCardId[] {
  return parseHidden(show ? hidden.filter((x) => x !== id) : [...hidden, id]);
}

/** localStorage key of the opt-in widgets the owner turned on (comma-separated card ids); an opt-in widget missing here is hidden. */
export const DOCK_OPTIN_KEY = "cm-workspace-dock-optin";

/** The widgets hidden until the owner turns them on. */
export const defaultHidden = (): DockCardId[] => parseHidden(DOCK_OPT_IN);

export function readHidden(): DockCardId[] {
  try {
    const on = (localStorage.getItem(DOCK_OPTIN_KEY) ?? "").split(",");
    return parseHidden([...(localStorage.getItem(DOCK_HIDDEN_KEY) ?? "").split(","), ...DOCK_OPT_IN.filter((id) => !on.includes(id))]);
  } catch { return defaultHidden(); } // storage blocked: the default set
}

/** Saves the hidden widgets; none hidden removes the key. An opt-in widget that is not hidden is remembered as turned on. */
export function writeHidden(hidden: readonly DockCardId[]): void {
  try {
    const plain = hidden.filter((id) => !DOCK_OPT_IN.includes(id));
    if (plain.length === 0) localStorage.removeItem(DOCK_HIDDEN_KEY);
    else localStorage.setItem(DOCK_HIDDEN_KEY, plain.join(","));
    const on = DOCK_OPT_IN.filter((id) => !hidden.includes(id));
    if (on.length === 0) localStorage.removeItem(DOCK_OPTIN_KEY);
    else localStorage.setItem(DOCK_OPTIN_KEY, on.join(","));
  } catch { /* storage blocked: the choice holds for this page view */ }
  notifyDockPrefs();
}
