/** What a key does in the image viewer. */
export type LightboxAct = "close" | "prev" | "next" | "zoomIn" | "zoomOut" | "fit";

const KEYS: Record<string, LightboxAct> = { Escape: "close", ArrowLeft: "prev", ArrowRight: "next", "+": "zoomIn", "=": "zoomIn", "-": "zoomOut", "0": "fit" };

/** The viewer action of `key`, or null for a key it ignores. */
export const lightboxAct = (key: string): LightboxAct | null => KEYS[key] ?? null;

/** Index `d` steps from `i` in a list of `n`, wrapping at both ends. */
export const stepIndex = (i: number, d: number, n: number): number => (((i + d) % n) + n) % n;

/**
 * Where the viewer is in a list of image ids after the list changed: the shown id's place; if it is gone, the nearest remaining place
 * (the old index, kept inside the list); null when the list is empty (the viewer closes).
 */
export function shownIndex(ids: readonly string[], shown: string, lastIndex: number): number | null {
  if (ids.length === 0) return null;
  const at = ids.indexOf(shown);
  return at >= 0 ? at : Math.min(Math.max(lastIndex, 0), ids.length - 1);
}

/** The slice of a keyboard event the layer helpers use. */
export interface EscEvent { key: string; defaultPrevented?: boolean; preventDefault: () => void; stopPropagation: () => void }

/** An inner part (the delete confirm) takes Esc for itself: it runs `act`, and the layer around never sees that Esc. True when taken. */
export function claimEscape(e: EscEvent, act: () => void): boolean {
  if (e.key !== "Escape") return false;
  e.preventDefault();
  e.stopPropagation();
  act();
  return true;
}

/** The layer closes on an Esc nobody inside took. */
export const layerTakesEscape = (e: Pick<EscEvent, "key" | "defaultPrevented">): boolean => e.key === "Escape" && !e.defaultPrevented;

/** The focus target after the viewer closed: the thumbnail that opened it, else the layer's Collapse button. Moves focus only when it was lost (on the page body). */
export function restoreFocus(key: string | null, doc: Pick<Document, "querySelector" | "activeElement" | "body">): HTMLElement | null {
  const active = doc.activeElement;
  if (active && active !== doc.body) return null;
  const target = (key !== null ? doc.querySelector<HTMLElement>(`[data-file-key="${key.replace(/["\\]/g, "\\$&")}"]`) : null) ?? doc.querySelector<HTMLElement>('[id$="-collapse"]');
  target?.focus();
  return target;
}
