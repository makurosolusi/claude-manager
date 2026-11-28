// Fits a terminal grid to its box (instead of @xterm/addon-fit): measure one character cell, divide the box by it.

/** Same bounds as the host's term.resize (TERM_COLS_MAX/TERM_ROWS_MAX), with a usable minimum. */
export const FIT_MIN = { cols: 20, rows: 5 };
export const FIT_MAX = { cols: 500, rows: 200 };

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/** Whole columns and rows of `cell` that fit in `box`; null when either is not measurable yet (hidden or not laid out). */
export function fitGrid(box: { width: number; height: number }, cell: { width: number; height: number }): { cols: number; rows: number } | null {
  if (!(box.width > 0 && box.height > 0 && cell.width > 0 && cell.height > 0)) return null;
  return { cols: clamp(Math.floor(box.width / cell.width), FIT_MIN.cols, FIT_MAX.cols), rows: clamp(Math.floor(box.height / cell.height), FIT_MIN.rows, FIT_MAX.rows) };
}

/**
 * Measures one cell of `font` by laying out a 32-character probe inside `host`. Line height `normal` and a rounded-up height
 * match how xterm.js sizes a row at `lineHeight: 1`, so the grid never ends up a row taller than the box.
 */
export function measureCell(host: HTMLElement, font: { family: string; size: number }): { width: number; height: number } {
  const probe = document.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;line-height:normal;font-family:${font.family};font-size:${font.size}px`;
  probe.textContent = "W".repeat(32);
  host.appendChild(probe);
  const r = probe.getBoundingClientRect();
  probe.remove();
  return { width: r.width / 32, height: Math.ceil(r.height) };
}
