import { DOCK_CARD_IDS, DOCK_ITEM_IDS, DOCK_MERGED, DOCK_OPT_IN, notifyDockPrefs, storedIds, type DockCardId, type DockItemId } from "@/lib/workspace.layout.ts";

/** localStorage key of the Overview's card order (comma-separated card ids). */
export const DOCK_ORDER_KEY = "cm-workspace-dock-order";

/** Today's id of a stored one: a merged card for its parts, else the id itself. */
const today = (id: string): string => DOCK_CARD_IDS.find((c) => DOCK_MERGED[c]?.includes(id)) ?? id;

/** Cards a saved order that lacks them gets on top. */
const ON_TOP: ReadonlySet<DockCardId> = new Set<DockCardId>(["needs", "since"]);

/**
 * The saved order first (known, unique ids only), then every other card in its default place: a card added later appends at the end.
 * A merged card stands where the first of its parts stood. What waits on the owner is on top until he moves it himself, then what
 * happened while he was away.
 */
export function orderCards(saved: readonly string[], all: readonly DockCardId[] = DOCK_CARD_IDS): DockCardId[] {
  const known = new Set<string>(all);
  const first = [...new Set(saved.map(today))].filter((id): id is DockCardId => known.has(id));
  const rest = all.filter((id) => !first.includes(id));
  const top = rest.filter((id) => ON_TOP.has(id));
  const lead = first[0] === "needs" ? first.splice(0, 1) : [];
  return [...lead, ...top, ...first, ...rest.filter((id) => !ON_TOP.has(id))];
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

/** localStorage key of the cards the owner turned on or moved himself (comma list): they stay as one line when they have nothing to say. */
export const DOCK_KEPT_KEY = "cm-workspace-dock-kept";
/** The default order before cards merged (3.31): what a stored order without DOCK_KEPT_KEY is compared with. */
const OLD_ORDER = ["work", "reminders", "nextup", "running", "browser", "team", "session", "files", "notes", "jobs", "learning", "threads", "telegram", "contacts"];

/** The cards an older stored order moved: what is left out of its longest run that still follows the old default. */
export function placedIn(saved: readonly string[]): DockCardId[] {
  const ids = [...new Set(saved)].filter((id) => OLD_ORDER.includes(id));
  let best: string[] = [];
  const runs: string[][] = [];
  for (const id of ids) {
    const before = runs.filter((r) => OLD_ORDER.indexOf(r.at(-1)!) < OLD_ORDER.indexOf(id)).reduce<string[]>((a, b) => (b.length > a.length ? b : a), []);
    const run = [...before, id];
    runs.push(run);
    if (run.length > best.length) best = run;
  }
  const moved = ids.filter((id) => !best.includes(id)).map(today);
  return DOCK_CARD_IDS.filter((id) => moved.includes(id));
}

/** The cards that stay as a line: the stored list, or on an install that predates it what the older order and the turned on widgets say. */
export function readKept(): DockCardId[] {
  try {
    const stored = localStorage.getItem(DOCK_KEPT_KEY);
    if (stored !== null) return storedIds(stored.split(","), DOCK_CARD_IDS);
    const on = (localStorage.getItem(DOCK_OPTIN_KEY) ?? "").split(",");
    const placed = placedIn((localStorage.getItem(DOCK_ORDER_KEY) ?? "").split(","));
    return DOCK_CARD_IDS.filter((id) => on.includes(id) || placed.includes(id));
  } catch { return []; } // storage blocked: no choice is known
}

/** Saves the kept cards (also an empty list: from then on nothing is guessed from an older order). */
export function writeKept(kept: readonly DockCardId[]): void {
  try { localStorage.setItem(DOCK_KEPT_KEY, kept.join(",")); } catch { /* storage blocked: the choice holds for this page view */ }
}

/** localStorage key of the widgets the owner hid in Customize widgets (comma-separated ids). */
export const DOCK_HIDDEN_KEY = "cm-workspace-dock-hidden";

/** The hidden widgets: known, unique ids in registry order (an id a later version dropped is ignored; a merged card only with all its parts). */
export const parseHidden = (saved: readonly string[], all: readonly DockItemId[] = DOCK_ITEM_IDS): DockItemId[] => storedIds(saved, all);

/** `hidden` with `id` shown again (`show`) or hidden; the result keeps registry order. */
export function setShown(hidden: readonly DockItemId[], id: DockItemId, show: boolean): DockItemId[] {
  return parseHidden(show ? hidden.filter((x) => x !== id) : [...hidden, id]);
}

/** localStorage key of the opt-in widgets the owner turned on (comma-separated card ids); an opt-in widget missing here is hidden. */
export const DOCK_OPTIN_KEY = "cm-workspace-dock-optin";

/** The widgets hidden until the owner turns them on. */
export const defaultHidden = (): DockItemId[] => parseHidden(DOCK_OPT_IN);

export function readHidden(): DockItemId[] {
  try {
    const on = (localStorage.getItem(DOCK_OPTIN_KEY) ?? "").split(",");
    // Learning used to be on for everybody: an owner who placed it keeps it.
    if (readKept().includes("learning")) on.push("learning");
    return parseHidden([...(localStorage.getItem(DOCK_HIDDEN_KEY) ?? "").split(","), ...DOCK_OPT_IN.filter((id) => !on.includes(id))]);
  } catch { return defaultHidden(); } // storage blocked: the default set
}

/** Saves the hidden widgets; none hidden removes the key. An opt-in widget that is not hidden is remembered as turned on. */
export function writeHidden(hidden: readonly DockItemId[]): void {
  try {
    const plain = hidden.filter((id) => !(DOCK_OPT_IN as readonly DockItemId[]).includes(id));
    if (plain.length === 0) localStorage.removeItem(DOCK_HIDDEN_KEY);
    else localStorage.setItem(DOCK_HIDDEN_KEY, plain.join(","));
    const on = DOCK_OPT_IN.filter((id) => !hidden.includes(id));
    if (on.length === 0) localStorage.removeItem(DOCK_OPTIN_KEY);
    else localStorage.setItem(DOCK_OPTIN_KEY, on.join(","));
  } catch { /* storage blocked: the choice holds for this page view */ }
  notifyDockPrefs();
}
