import { useEffect, useState } from "react";
import { watchWidth } from "@/lib/workspace.layout.ts";

/** localStorage key of the Files panel's view and thumbnail size (this browser's owner; one choice for every chat). */
export const FILES_VIEW_KEY = "cm-files-view";
export const FILES_VIEWS = ["grid", "list"] as const;
export const FILES_SIZES = ["small", "medium", "large"] as const;
export type FilesViewMode = (typeof FILES_VIEWS)[number];
export type FilesSize = (typeof FILES_SIZES)[number];
export interface FilesPrefs { view: FilesViewMode; size: FilesSize }
export const FILES_DEFAULTS: FilesPrefs = { view: "grid", size: "medium" };

/** The widest a grid cell aims to be, per size: a wider panel fits more of them. */
const CELL_PX: Record<FilesSize, number> = { small: 72, medium: 108, large: 160 };
export const GRID_MIN_COLS = 2;
export const GRID_MAX_COLS = 4;

/** Grid columns for a panel `width` px wide: as many cells of the size as fit, kept between 2 and 4. */
export function gridColumns(width: number, size: FilesSize): number {
  return Math.max(GRID_MIN_COLS, Math.min(GRID_MAX_COLS, Math.floor(width / CELL_PX[size])));
}

/** The saved prefs; anything missing, junk or unreadable falls back to the defaults per field. */
export function readFilesPrefs(): FilesPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(FILES_VIEW_KEY) ?? "{}") as Partial<Record<keyof FilesPrefs, unknown>>;
    return {
      view: FILES_VIEWS.find((v) => v === raw.view) ?? FILES_DEFAULTS.view,
      size: FILES_SIZES.find((s) => s === raw.size) ?? FILES_DEFAULTS.size,
    };
  } catch {
    // Storage blocked or junk in it: the defaults.
    return FILES_DEFAULTS;
  }
}

/** Saves the prefs; blocked storage only loses the memory. */
export function writeFilesPrefs(p: FilesPrefs): void {
  try { localStorage.setItem(FILES_VIEW_KEY, JSON.stringify(p)); } catch { /* storage blocked: the choice holds for this page view only */ }
}

/** A callback ref for the element to measure, and its width in px now and after every resize (0 before the first reading). */
export function useElementWidth(): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => (el ? watchWidth(el, setWidth) : undefined), [el]);
  return [setEl, width];
}

/** The Files panel's view and size, remembered. */
export function useFilesPrefs() {
  const [prefs, setPrefs] = useState(readFilesPrefs);
  const set = (patch: Partial<FilesPrefs>) => setPrefs((p) => { const next = { ...p, ...patch }; writeFilesPrefs(next); return next; });
  return { ...prefs, setView: (view: FilesViewMode) => set({ view }), setSize: (size: FilesSize) => set({ size }) };
}
export type FilesPrefsApi = ReturnType<typeof useFilesPrefs>;
