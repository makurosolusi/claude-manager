/** localStorage key of the projects pane width the owner dragged to. */
export const RAIL_WIDTH_KEY = "cm-workspace-rail-width";
export const RAIL_MIN_PX = 240;
export const RAIL_MAX_PX = 560;
export const RAIL_DEFAULT_PX = 300;
export const RAIL_STEP_PX = 16;
/** Widest share of the viewport the pane may take, so the chat keeps its room. */
const MAX_VW = 0.45;

/** A pane width kept between the minimum and the smaller of 560 px and 45 % of the viewport (never below the minimum). */
export function clampRailWidth(w: number, viewport: number): number {
  const max = Math.max(RAIL_MIN_PX, Math.min(RAIL_MAX_PX, Math.floor(viewport * MAX_VW)));
  return Math.round(Math.max(RAIL_MIN_PX, Math.min(Number.isNaN(w) ? RAIL_DEFAULT_PX : w, max)));
}

/** The saved width (the default when none, unreadable or storage is blocked). Clamp it on use: the viewport may differ. */
export function readRailWidth(): number {
  try { return Number(localStorage.getItem(RAIL_WIDTH_KEY)) || RAIL_DEFAULT_PX; } catch { return RAIL_DEFAULT_PX; }
}

export function saveRailWidth(w: number): void {
  try { localStorage.setItem(RAIL_WIDTH_KEY, String(w)); } catch { /* storage blocked: the width holds for this page view only */ }
}

/** The width a key asks for from `w`: ←/→ in 16 px steps, Home the minimum, End the maximum; null for any other key. */
export function railKeyWidth(key: string, w: number): number | null {
  return key === "ArrowLeft" ? w - RAIL_STEP_PX : key === "ArrowRight" ? w + RAIL_STEP_PX : key === "Home" ? RAIL_MIN_PX : key === "End" ? Infinity : null;
}
