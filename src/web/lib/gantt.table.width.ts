/** localStorage key of the Gantt table width the owner dragged to. */
export const TABLE_WIDTH_KEY = "cm-gantt-table-width";
export const TABLE_MIN_PX = 220;
export const TABLE_DEFAULT_PX = 560;
export const TABLE_STEP_PX = 16;
/** Widest share of the chart's box the table may take, so the calendar keeps its room. */
const MAX_SHARE = 0.7;

/** A table width kept between the minimum and 70 % of the box (never below the minimum). */
export function clampTableWidth(w: number, box: number): number {
  const max = Math.max(TABLE_MIN_PX, Math.floor(box * MAX_SHARE));
  return Math.round(Math.max(TABLE_MIN_PX, Math.min(Number.isNaN(w) ? TABLE_DEFAULT_PX : w, max)));
}

/** The saved width (the default when none, unreadable or storage is blocked). Clamp it on use: the box may differ. */
export function readTableWidth(): number {
  try { return Number(localStorage.getItem(TABLE_WIDTH_KEY)) || TABLE_DEFAULT_PX; } catch { return TABLE_DEFAULT_PX; }
}

export function saveTableWidth(w: number): void {
  try { localStorage.setItem(TABLE_WIDTH_KEY, String(w)); } catch { /* storage blocked: the width holds for this page view only */ }
}

/** The width a key asks for from `w`: ←/→ in 16 px steps, Home the minimum, End the maximum; null for any other key. */
export function tableKeyWidth(key: string, w: number): number | null {
  return key === "ArrowLeft" ? w - TABLE_STEP_PX : key === "ArrowRight" ? w + TABLE_STEP_PX : key === "Home" ? TABLE_MIN_PX : key === "End" ? Infinity : null;
}
