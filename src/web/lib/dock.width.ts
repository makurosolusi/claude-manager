import { DOCK_PX } from "@/lib/workspace.layout.ts";

/** localStorage key of the dock width the owner dragged to (per machine). */
export const DOCK_WIDTH_KEY = "cm-workspace-dock-width";
export const DOCK_MIN_PX = 240;
export const DOCK_MAX_PX = 640;
export const DOCK_DEFAULT_PX = DOCK_PX;
export const DOCK_STEP_PX = 16;
/** Widest share of the viewport the dock may take, so the chat keeps its room. */
const MAX_VW = 0.45;

/** A dock width kept between the minimum and the smaller of the maximum and 45 % of the viewport (never below the minimum). */
export function clampDockWidth(w: number, viewport: number): number {
  const max = Math.max(DOCK_MIN_PX, Math.min(DOCK_MAX_PX, Math.floor(viewport * MAX_VW)));
  return Math.round(Math.max(DOCK_MIN_PX, Math.min(Number.isNaN(w) ? DOCK_DEFAULT_PX : w, max)));
}

/** The saved width (the default when none, unreadable or storage is blocked). Clamp it on use: the viewport may differ. */
export function readDockWidth(): number {
  try { return Number(localStorage.getItem(DOCK_WIDTH_KEY)) || DOCK_DEFAULT_PX; } catch { return DOCK_DEFAULT_PX; }
}

/** Saves the width; blocked storage only loses the memory. */
export function saveDockWidth(w: number): void {
  try { localStorage.setItem(DOCK_WIDTH_KEY, String(w)); } catch { /* storage blocked: the width holds for this page view only */ }
}

/** The width a key asks for from `w`: the dock sits at the right, so ← widens and → narrows (16 px); Home the minimum, End the maximum; null for any other key. */
export function dockKeyWidth(key: string, w: number): number | null {
  return key === "ArrowLeft" ? w + DOCK_STEP_PX : key === "ArrowRight" ? w - DOCK_STEP_PX : key === "Home" ? DOCK_MIN_PX : key === "End" ? Infinity : null;
}

/** The width while dragging the left edge: moving left by `dx` px widens the dock by `dx`. */
export const dragDockWidth = (startWidth: number, startX: number, x: number): number => startWidth + (startX - x);
