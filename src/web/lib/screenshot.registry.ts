// One shortcut, one editor: composers register here and only one of them handles Ctrl/Cmd+Shift+S.

import { isScreenshotKey } from "@/lib/screenshot.keys.ts";

export type ShotEntry = {
  /** Opens the capture flow for this composer. */
  start: () => void;
  /** Whether `node` is inside this composer (focus tracking). */
  contains: (node: EventTarget | null) => boolean;
  /** Whether the composer is on screen. */
  visible: () => boolean;
};

const entries: ShotEntry[] = [];
let lastFocused: ShotEntry | null = null;
let listening = false;

/** The visible composer last focused, else the last mounted visible one, else null. */
export function pickEntry(list: readonly ShotEntry[], focused: ShotEntry | null): ShotEntry | null {
  if (focused && list.includes(focused) && focused.visible()) return focused;
  return [...list].reverse().find((e) => e.visible()) ?? null;
}

/** Runs the shortcut for exactly one registered composer; true when it did. */
export function runShortcut(e: Parameters<typeof isScreenshotKey>[0], platform: string): boolean {
  if (!isScreenshotKey(e, platform)) return false;
  const target = pickEntry(entries, lastFocused);
  target?.start();
  return target !== null;
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("focusin", (ev) => { lastFocused = entries.find((x) => x.contains(ev.target)) ?? lastFocused; });
  window.addEventListener("keydown", (ev) => { if (runShortcut(ev, navigator.platform)) ev.preventDefault(); });
}

/** Adds a composer; the returned function removes it. */
export function registerScreenshot(entry: ShotEntry): () => void {
  entries.push(entry);
  listen();
  return () => {
    const i = entries.indexOf(entry);
    if (i >= 0) entries.splice(i, 1);
    if (lastFocused === entry) lastFocused = null;
  };
}

/** Test seam: forget every registration. */
export function resetScreenshotRegistry(): void { entries.length = 0; lastFocused = null; }
