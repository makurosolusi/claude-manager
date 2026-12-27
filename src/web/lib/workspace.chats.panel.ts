import { useSyncExternalStore } from "react";

/** localStorage keys of the chats panel: folded to its header, and the height the owner gave the projects tree above it. */
export const CHATS_OPEN_KEY = "cm-workspace-chats-open";
export const TREE_HEIGHT_KEY = "cm-workspace-tree-height";
/** Neither the tree nor the chats panel goes below this, in px. */
export const PANE_MIN_PX = 120;
export const PANE_STEP_PX = 16;
/** Id of the chats panel, for the toggle's aria-controls. */
export const CHATS_PANEL_ID = "workspace-chats-panel";

/** A tree height that leaves both sides at least 120 px; `total` is the height of the column they share (the divider's own few px included). */
export function clampTreeHeight(h: number, total: number): number {
  return Math.round(Math.max(PANE_MIN_PX, Math.min(Number.isNaN(h) ? PANE_MIN_PX : h, total - PANE_MIN_PX)));
}

/** The height a key asks for from `h` (↑ up 16 px, ↓ down 16 px, Home the minimum, End the maximum); null for any other key. */
export const paneKeyHeight = (key: string, h: number): number | null =>
  key === "ArrowUp" ? h - PANE_STEP_PX : key === "ArrowDown" ? h + PANE_STEP_PX : key === "Home" ? PANE_MIN_PX : key === "End" ? Infinity : null;

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null): void => {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage blocked: the choice holds for this page view only */ }
};
/** The saved tree height, or null (none or unreadable: the pane's own default). */
export const readTreeHeight = (): number | null => { const n = Number(read(TREE_HEIGHT_KEY)); return n > 0 ? n : null; };
export const saveTreeHeight = (h: number | null): void => write(TREE_HEIGHT_KEY, h === null ? null : String(h));
/** Closed until he opens it. */
export const readChatsOpen = (): boolean => read(CHATS_OPEN_KEY) === "open";
export const saveChatsOpen = (open: boolean): void => write(CHATS_OPEN_KEY, open ? "open" : "closed");

export interface ChatsPanel { open: boolean; toggle: () => void; height: number | null; setHeight: (h: number | null, persist: boolean) => void }

let state = { open: false, height: null as number | null };
const listeners = new Set<() => void>();
const set = (next: typeof state): void => { state = next; listeners.forEach((l) => l()); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** Storage until someone listens, then the shared state (which storage, blocked or not, can't undo). */
const snapshot = () => {
  if (listeners.size) return state;
  const open = readChatsOpen(), height = readTreeHeight();
  if (open !== state.open || height !== state.height) state = { open, height };
  return state;
};
const toggle = (): void => { saveChatsOpen(!state.open); set({ ...state, open: !state.open }); };
const setHeight = (height: number | null, persist: boolean): void => { if (persist) saveTreeHeight(height); set({ ...state, height }); };

/** Unfolds the left list; set while that list is folded to its narrow strip, where the history is not on screen. */
let unfold: (() => void) | null = null;
const setUnfold = (next: typeof unfold): void => { unfold = next; listeners.forEach((l) => l()); };
/** The list says it is folded; call the returned function once it is not. */
export function listFolded(expand: () => void): () => void {
  setUnfold(expand);
  return () => { if (unfold === expand) setUnfold(null); };
}
const onScreen = (): boolean => snapshot().open && !unfold;
/** True while the history is really on screen: open, in a list that is not folded. */
export const useHistoryOnScreen = (): boolean => useSyncExternalStore(subscribe, onScreen, onScreen);
/** The status bar's button and ⌥H: a folded list unfolds with the history open, else the history opens or closes. */
export function pressHistory(): void {
  if (!unfold) return toggle();
  if (!snapshot().open) toggle();
  unfold();
}

/** Open/closed and the tree height of the chats panel: one state for the tab, so every button and ⌥H agree. */
export function useChatsPanel(): ChatsPanel {
  const { open, height } = useSyncExternalStore(subscribe, snapshot, snapshot);
  return { open, height, toggle, setHeight };
}
