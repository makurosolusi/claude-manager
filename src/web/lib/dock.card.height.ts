import { DOCK_CARD_IDS, type DockCardId } from "@/lib/workspace.layout.ts";

/** localStorage key of the card heights the owner dragged to (per machine): `{ id: px }`. */
export const CARD_HEIGHTS_KEY = "cm-workspace-dock-heights";
export const CARD_MIN_PX = 96;
export const CARD_MAX_PX = 900;
export const CARD_STEP_PX = 16;
/** Tallest share of the window a card's body may take. */
const MAX_VH = 0.8;

export type CardHeights = Partial<Record<DockCardId, number>>;

export const maxCardHeight = (viewport: number): number => Math.max(CARD_MIN_PX, Math.min(CARD_MAX_PX, Math.floor(viewport * MAX_VH)));

export const clampCardHeight = (px: number, viewport: number): number => Math.round(Math.max(CARD_MIN_PX, Math.min(px, maxCardHeight(viewport))));

/** The saved heights of known cards; anything unreadable is left out. Clamp on use: the window may differ. */
export function readCardHeights(): CardHeights {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CARD_HEIGHTS_KEY) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    const of = saved as Record<string, unknown>;
    return Object.fromEntries(DOCK_CARD_IDS.flatMap((id) => (Number.isFinite(of[id]) ? [[id, of[id]]] : [])));
  } catch { return {}; } // junk or blocked storage: every card is automatic
}

/** Saves the heights; blocked storage only loses the memory. */
export function saveCardHeights(heights: CardHeights): void {
  try { localStorage.setItem(CARD_HEIGHTS_KEY, JSON.stringify(heights)); } catch { /* storage blocked: the heights hold for this page view only */ }
}

/** The height a key asks for from `h`: ↓ taller, ↑ shorter, Home and End the limits, Enter automatic (null); undefined for any other key. */
export function cardKeyHeight(key: string, h: number): number | null | undefined {
  return key === "ArrowDown" ? h + CARD_STEP_PX : key === "ArrowUp" ? h - CARD_STEP_PX : key === "Home" ? CARD_MIN_PX : key === "End" ? Infinity : key === "Enter" ? null : undefined;
}
