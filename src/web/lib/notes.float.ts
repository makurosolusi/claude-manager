// The floating Notes panel in the Workspace: where it sits, how it moves and resizes, what is remembered, and the events that open it. Pure.
import { hashHref } from "./hash.route.ts";

export interface Rect { x: number; y: number; w: number; h: number }
export interface PanelPref { rect: Rect; docked: boolean }

export const MIN_W = 320;
export const MIN_H = 360;
/** Below this viewport width the panel is a full-width sheet (no dragging). */
export const SHEET_BELOW_PX = 640;
export const PREF_KEY = "cm-notes-float";
/** Window event: toggle the panel (no detail) or open it on a note (`detail.id`). */
export const NOTES_PANEL_EVENT = "cm:notes-panel";
/** Under the 3rem workspace header, so the header buttons stay in reach. */
const TOP_PX = 56;
/** Room kept free under the default panel for the composer and its Send button. */
const COMPOSER_RESERVE_PX = 200;
const EDGE_PX = 16;
const DEFAULT_W = 380;
const DEFAULT_H = 560;
/** The strip of the panel that must stay on screen so it can be dragged back. */
const GRAB_PX = 48;

const within = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Keeps `r` at least the minimum size, no larger than the viewport, and with its header on screen. */
export function clampRect(r: Rect, vw: number, vh: number): Rect {
  const w = within(r.w, MIN_W, vw);
  const h = within(r.h, MIN_H, vh - TOP_PX);
  return { w, h, x: within(r.x, GRAB_PX - w, vw - GRAB_PX), y: within(r.y, 0, vh - GRAB_PX) };
}

/** First open: the right side, under the header, short enough to leave the composer's Send button uncovered. */
export function defaultRect(vw: number, vh: number): Rect {
  const h = within(vh - TOP_PX - COMPOSER_RESERVE_PX, MIN_H, DEFAULT_H);
  return clampRect({ w: DEFAULT_W, h, x: vw - DEFAULT_W - EDGE_PX, y: TOP_PX }, vw, vh);
}

/** `r` moved by the drag (dx, dy), kept on screen. */
export const moveRect = (r: Rect, dx: number, dy: number, vw: number, vh: number): Rect => clampRect({ ...r, x: r.x + dx, y: r.y + dy }, vw, vh);

/** `r` resized from its bottom-right corner (floating) or its left edge (docked, `fromLeft`: the right edge stays put). */
export function resizeRect(r: Rect, dx: number, dy: number, vw: number, vh: number, fromLeft = false): Rect {
  if (!fromLeft) return clampRect({ ...r, w: r.w + dx, h: r.h + dy }, vw, vh);
  const w = within(r.w - dx, MIN_W, vw);
  return clampRect({ ...r, w, x: r.x + r.w - w }, vw, vh);
}

const isRect = (v: unknown): v is Rect => !!v && typeof v === "object" && ["x", "y", "w", "h"].every((k) => Number.isFinite((v as Record<string, unknown>)[k]));

/** The remembered position, size and dock choice, re-fitted to this viewport; the default when nothing usable is stored. */
export function readPref(vw: number, vh: number, store?: Pick<Storage, "getItem">): PanelPref {
  try {
    const raw = (store ?? localStorage).getItem(PREF_KEY);
    const v = raw ? (JSON.parse(raw) as { rect?: unknown; docked?: unknown }) : null;
    if (v && isRect(v.rect)) return { rect: clampRect(v.rect, vw, vh), docked: v.docked === true };
  } catch { /* unreadable or blocked storage: start from the default */ }
  return { rect: defaultRect(vw, vh), docked: false };
}

/** Remembers the panel; blocked storage only loses the memory. */
export function writePref(pref: PanelPref, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(PREF_KEY, JSON.stringify(pref)); } catch { /* storage blocked: the choice holds for this page view only */ }
}

/** ⌘⇧N / Ctrl+Shift+N. */
export const isNotesShortcut = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean =>
  (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "n";

/** Monaco and xterm own their keys: the shortcut stays out of them. */
export const OWN_KEYS_SELECTOR = ".monaco-editor, .xterm";
export const inOwnKeys = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest(OWN_KEYS_SELECTOR);

/** The `detail` of NOTES_PANEL_EVENT; the panel sets `handled` so the sender knows one is mounted. */
export interface PanelRequest { id?: string; handled?: boolean }

/** Asks the floating panel to open on note `id`; with no panel on this page, goes to the full Notes page. */
export function openNotesPanel(id: string): void {
  const detail: PanelRequest = { id };
  window.dispatchEvent(new CustomEvent<PanelRequest>(NOTES_PANEL_EVENT, { detail }));
  if (!detail.handled) location.hash = hashHref("/notes", { id });
}

/** Text of a note for the composer: its title, then the body. */
export const noteQuoteText = (title: string, body: string): string => [title.trim(), body.trim()].filter(Boolean).join("\n\n");
