import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { MessageSquare, Mic, Minimize2, Pause, PhoneOff, PictureInPicture, PictureInPicture2, Play, Send } from "lucide-react";
import { CompanionBalloon } from "@/components/companion.balloon.tsx";
import { HeldNotice, HeldPopOut } from "@/components/held.notice.tsx";
import { DRAWER_WIDE } from "@/components/shell.drawer.tsx";
import { CompanionFace, MOOD_SAY, moodOf } from "@/components/companion.avatar.tsx";
import { BUTTON_PX, RadialMenu, StatusPill, TOUCH_BUTTON_PX, type MenuAction } from "@/components/companion.menu.tsx";
import { SpeechBubble } from "@/components/companion.subtitle.tsx";
import { raiseRegion } from "@/components/toaster.tsx";
import { useCompanionPip } from "@/lib/companion.pip.ts";
import { stackBox } from "@/lib/composer.stack.ts";
import { onScreen } from "@/components/keep.tsx";
import { GREET_MS, watchVoiceReady } from "@/lib/companion.ready.ts";
import { DOCK_ID } from "@/lib/workspace.layout.ts";
import { centralHref, centralOf } from "@/lib/central.ts";
import { bindCentral, COMPANION_ATTR, interruptConversation, isRunning, pauseConversation, resumeConversation, sendNowConversation, startConversation, stopConversation, targetOf, useAppConversation, type AppConversation } from "@/lib/conversation.app.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import { liveLabel } from "@/components/conversation.button.tsx";
import { hashHref, isChatPath, type Route } from "@/lib/hash.route.ts";
import { FULL_PICTURE_SELECTOR, Z } from "@/lib/layers.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useViewport } from "@/lib/notes.float.use.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { words } from "../../lang/lang.ts";

// The floating manager companion (T-857): on every page, draggable, its place remembered. Click it for its radial menu of icon buttons
// (start or end the conversation, resume, open the chat, pop out, minimize: companion.menu.tsx); Esc closes the menu. Its speech bubble
// (companion.subtitle.tsx) shows the owner's live words as he speaks; on an open chat the composer shows them instead. Minimize
// (T-879) tucks it into the header's manager menu (presence.pill.tsx), where Central's row brings it back. It sits in the top layer, inside
// a full-screen view or open modal dialog when there is one, so it stays on top and clickable on every page (T-911).

const SAY = words(
  {
    companion: "Companion", status: (what: string) => `Companion, ${what}`, sendingIn: (n: number) => `sending in ${n}`,
    end: "End conversation", start: "Start conversation", startWhy: "Start conversation: open a chat first, the companion talks with its manager",
    resume: "Resume listening", pause: "Pause", pauseTip: "Pause: stop sending for now; nothing you say is sent until you resume", sendNow: "Send now", openChat: "Open chat",
    pipBack: "Back into the page", pipOut: "Pop out (stays on top)", minimize: "Minimize", minimizeTip: "Minimize into the header: Central's row in the managers menu brings it back",
    endShort: "End", talk: "Talk",
  },
  {
    companion: "Pendamping", status: (what) => `Pendamping, ${what}`, sendingIn: (n) => `mengirim dalam ${n}`,
    end: "Akhiri percakapan", start: "Mulai percakapan", startWhy: "Mulai percakapan: buka chat dulu, pendamping berbicara dengan manager-nya",
    resume: "Lanjut mendengarkan", pause: "Jeda", pauseTip: "Jeda: berhenti mengirim dulu; ucapan Anda tidak dikirim sampai dilanjutkan", sendNow: "Kirim sekarang", openChat: "Buka chat",
    pipBack: "Kembalikan ke halaman", pipOut: "Keluarkan jendela (tetap di atas)", minimize: "Ciutkan", minimizeTip: "Ciutkan ke header: baris Central di menu manager memunculkannya lagi",
    endShort: "Akhiri", talk: "Bicara",
  },
);

export const COMPANION_KEY = "cm.voice.companion";
export const COMPANION_EVENT = "cm-voice-companion-pref";
/** Set once the companion's state was written by this version: from then on a stored "off" means the Settings switch, not the old Hide. */
export const COMPANION_MIGRATED_KEY = "cm.voice.companion.v2";
/** Set once voice was usable while the owner had not chosen: the companion then stays open in this browser. Not his choice. */
export const COMPANION_OPENED_KEY = "cm.voice.companion.opened";
const POS_KEY = "cm-companion-pos";
/** Avatar size: desktop, and below PHONE_BELOW_PX. */
export const SIZE_PX = 84;
export const PHONE_SIZE_PX = 60;
const PHONE_BELOW_PX = 640;
const EDGE_PX = 8;
const GAP_PX = 12;
/** Pointer travel before a press becomes a drag instead of a click. */
const DRAG_SLOP_PX = 5;
/** How often the companion checks the composer is still clear (it mounts and grows after the page). */
const DODGE_CHECK_MS = 1000;

/** The companion in this browser: shown, minimized into the header, or off (the Settings switch). */
export type CompanionMode = "on" | "min" | "off";

/** The per-browser companion state. With nothing chosen it is minimized until voice was usable once. The old "Hide companion" stored
 * "off" like the Settings switch, with no way back in sight; a stored "off" from before this version (no COMPANION_MIGRATED_KEY)
 * therefore reads as minimized, so the header brings it back. */
export function companionMode(store?: Pick<Storage, "getItem">): CompanionMode {
  try {
    const s = store ?? localStorage;
    const v = s.getItem(COMPANION_KEY);
    if (v === null) return s.getItem(COMPANION_OPENED_KEY) ? "on" : "min";
    if (v === "min") return "min";
    if (v !== "off") return "on";
    return s.getItem(COMPANION_MIGRATED_KEY) ? "off" : "min";
  } catch { return "on"; } // storage off (private mode): the default
}
function writeMode(mode: CompanionMode, store?: Pick<Storage, "setItem">): void {
  try {
    const s = store ?? localStorage;
    s.setItem(COMPANION_KEY, mode);
    s.setItem(COMPANION_MIGRATED_KEY, "1");
  } catch { /* storage blocked: the choice holds for this page view only */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(COMPANION_EVENT));
}
/** Nothing chosen and not opened yet: voice becoming usable may still open the companion. */
function awaitsVoice(store?: Pick<Storage, "getItem">): boolean {
  try {
    const s = store ?? localStorage;
    return s.getItem(COMPANION_KEY) === null && !s.getItem(COMPANION_OPENED_KEY);
  } catch { return false; } // storage off: companionMode already reads "on"
}
/** Voice is usable: opens a companion the owner never chose about, once per browser. True when it did. */
export function openByReadiness(store?: Pick<Storage, "getItem" | "setItem">): boolean {
  if (!awaitsVoice(store)) return false;
  try { (store ?? localStorage).setItem(COMPANION_OPENED_KEY, "1"); } catch { return false; /* storage full or blocked: it stays in the header */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(COMPANION_EVENT));
  return true;
}
/** The Settings switch: on unless turned off here (minimized counts as on). */
export const companionOn = (store?: Pick<Storage, "getItem">): boolean => companionMode(store) !== "off";
export const setCompanionOn = (on: boolean, store?: Pick<Storage, "setItem">): void => writeMode(on ? "on" : "off", store);
/** Minimize into the header, or bring it back. */
export const setCompanionMinimized = (min: boolean, store?: Pick<Storage, "setItem">): void => writeMode(min ? "min" : "on", store);

export function useCompanionMode(): CompanionMode {
  const [mode, setMode] = useState(companionMode);
  useEffect(() => {
    const again = () => setMode(companionMode());
    window.addEventListener(COMPANION_EVENT, again);
    return () => window.removeEventListener(COMPANION_EVENT, again);
  }, []);
  return mode;
}
export const useCompanionPref = (): boolean => useCompanionMode() !== "off";

/** Where the companion sits: its distance from the window's right and bottom edges, so it stays in its corner when the window resizes. */
export interface Spot { right: number; bottom: number }
interface Box { x: number; y: number; w: number; h: number }
/** First place without a page to measure: bottom right, above where the chat's composer sits. */
export const DEFAULT_SPOT: Spot = { right: 24, bottom: 168 };
/** The page's main content column (app.tsx). */
const MAIN_ID = "main";
/** Right-side panels the first place stays left of while open: Files (workspace.panel PANEL_ID), the chat's dock (DOCK_ID) and docked
 * Tasks (tasks.panel TASKS_REGION_ID). Plain ids, not imports: those modules are whole panels of UI; a test keeps them in step. */
export const SIDE_PANEL_IDS = ["workspace-panel", DOCK_ID, "workspace-tasks"] as const;
/** A focused field the avatar moves off: text-like inputs, text areas, selects and editable regions. */
const FIELD = "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=range]), textarea, select, [contenteditable='true'], [contenteditable='']";

const within = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));
/** `--status-bar` (index.css) in px, for what is placed by script. */
const STATUS_BAR_PX = 28;
export const statusBarPx = (): number => (globalThis.matchMedia?.(DRAWER_WIDE)?.matches ? STATUS_BAR_PX : 0);
/** Keeps the whole avatar on screen, above the status bar. */
export const clampSpot = (s: Spot, size: number, vw: number, vh: number): Spot =>
  ({ right: within(s.right, EDGE_PX, vw - size - EDGE_PX), bottom: within(s.bottom, EDGE_PX + statusBarPx(), vh - size - EDGE_PX) });
const sameSpot = (a: Spot, b: Spot) => a.right === b.right && a.bottom === b.bottom;

/** True when the avatar at `s` and `box` do not overlap. */
const clearOf = (s: Spot, size: number, vw: number, vh: number, box: Box): boolean => {
  const x = vw - s.right - size, y = vh - s.bottom - size;
  return x >= box.x + box.w || x + size <= box.x || y >= box.y + box.h || y + size <= box.y;
};

/** Lifts the avatar above the composer stack (`composer`: banners, strips and the composer) when it would cover any of it; unchanged when clear. */
export function dodgeComposer(s: Spot, size: number, vw: number, vh: number, composer: Box | null): Spot {
  if (!composer || clearOf(s, size, vw, vh, composer)) return s;
  return clampSpot({ ...s, bottom: vh - composer.y + GAP_PX }, size, vw, vh);
}

/** The first place beside the composer stack: in the gutter between the chat column and `right` (the main column's right edge) when it holds the avatar and its gaps; else `first` (above the stack, via dodgeComposer). */
export function gutterSpot(first: Spot, size: number, vw: number, vh: number, right: number | null, stack: Box | null): Spot {
  if (!stack || right === null || right - (stack.x + stack.w) < size + 2 * GAP_PX) return first;
  return clampSpot({ right: vw - right + GAP_PX, bottom: vh - stack.y - stack.h + GAP_PX }, size, vw, vh);
}

/** Moves the avatar off a focused `field` under it: above it when there is room, else below it, else to its left; unchanged when clear. */
export function dodgeField(s: Spot, size: number, vw: number, vh: number, field: Box | null): Spot {
  if (!field || clearOf(s, size, vw, vh, field)) return s;
  if (field.y - GAP_PX - size >= EDGE_PX) return { ...s, bottom: vh - field.y + GAP_PX };
  if (field.y + field.h + GAP_PX + size <= vh - EDGE_PX) return { ...s, bottom: vh - field.y - field.h - GAP_PX - size };
  return clampSpot({ ...s, right: vw - field.x + GAP_PX }, size, vw, vh);
}

/** How finely the free places are tried. */
const FREE_STEP_PX = 24;
/** How far the avatar goes just to get off a row: beyond it, covering the row is better than crossing the screen. */
const ROW_REACH_PX = 240;
/**
 * The nearest place within ROW_REACH_PX that covers none of `controls`. When there is none, controls marked `row` (a full-width list
 * row stays easy to hit beside the avatar) may be covered: it stays, unless it covers another control, which it leaves for the
 * nearest place anywhere in `area`. Unchanged when clear, or when nothing better exists.
 */
export function dodgeControls(s: Spot, size: number, vw: number, vh: number, area: Box | null, controls: readonly (Box & { row?: boolean })[]): Spot {
  const free = (at: Spot, boxes: readonly Box[]) => boxes.every((b) => clearOf(at, size, vw, vh, b));
  if (!area || free(s, controls)) return s;
  const near: { at: Spot; far: number }[] = [];
  for (let x = area.x + EDGE_PX; x + size + EDGE_PX <= area.x + area.w; x += FREE_STEP_PX) {
    for (let y = area.y + EDGE_PX; y + size + EDGE_PX <= area.y + area.h; y += FREE_STEP_PX) {
      const at = { right: vw - x - size, bottom: vh - y - size };
      near.push({ at, far: Math.hypot(at.right - s.right, at.bottom - s.bottom) });
    }
  }
  near.sort((a, b) => a.far - b.far);
  const small = controls.filter((c) => !c.row);
  const close = near.find((n) => n.far <= ROW_REACH_PX && free(n.at, controls))?.at;
  return close ?? (free(s, small) ? s : near.find((n) => free(n.at, small))?.at ?? s);
}

/** True while the avatar at `at` is wholly inside `area` and covers none of `taken`: it stays there, so a scrolled page does not move it on every step. */
export function staysClear(at: Spot, size: number, vw: number, vh: number, area: Box | null, taken: readonly Box[]): boolean {
  if (!area) return false;
  const x = vw - at.right - size, y = vh - at.bottom - size;
  return x >= area.x && x + size <= area.x + area.w && y >= area.y && y + size <= area.y + area.h && taken.every((b) => clearOf(at, size, vw, vh, b));
}

/** The narrowest stretch of the column left of a side panel that the avatar (112 px and its gaps) can stand in; a full-page view leaves less. */
const BESIDE_PANEL_MIN_PX = 240;
/** Right edge of the main content column: #main's, cut at the left edge of an open right-side panel that leaves room beside it. */
export function columnRight(main: Box | null, panels: readonly Box[]): number | null {
  if (!main) return null;
  return panels.reduce((r, p) => (p.w > 0 && p.x - main.x >= BESIDE_PANEL_MIN_PX ? Math.min(r, p.x) : r), main.x + main.w);
}

/** A phone has no margin beside its text, so the first place there is low in the corner, just above the page's footer line (a composer still lifts it). */
export const PHONE_SPOT: Spot = { right: EDGE_PX, bottom: 48 };
/** The first place (nothing remembered): bottom right of the main content column (`right` its right edge), above the composer; on a phone the corner. */
export const defaultSpot = (vw: number, right: number | null): Spot =>
  vw < PHONE_BELOW_PX ? PHONE_SPOT : right === null ? DEFAULT_SPOT : { ...DEFAULT_SPOT, right: Math.max(DEFAULT_SPOT.right, vw - right + DEFAULT_SPOT.right) };

/** The place the owner dragged it to, or null (never moved: the first place follows the page). */
export function readSpot(store?: Pick<Storage, "getItem">): Spot | null {
  try {
    const v = JSON.parse((store ?? localStorage).getItem(POS_KEY) ?? "null") as Partial<Spot> | null;
    if (v && Number.isFinite(v.right) && Number.isFinite(v.bottom)) return { right: v.right!, bottom: v.bottom! };
  } catch { /* unreadable or blocked storage: the default place */ }
  return null;
}
/** Remembers where a drag ended; one that began in a sheet's head is not remembered. */
export function dropSpot(s: Spot, resting: boolean, store?: Pick<Storage, "setItem">): void {
  if (resting) return;
  try { (store ?? localStorage).setItem(POS_KEY, JSON.stringify(s)); } catch { /* storage blocked: the place holds for this page view only */ }
}

/** The dodged place after a check: none when `d` is `base`; else the one it is at while that still `stays` clear, unless that was a sheet head's. */
export function nextSpot(old: Spot | null, base: Spot, d: Spot, wasRested: boolean, stays: (at: Spot) => boolean): Spot | null {
  if (d === base) return null;
  return old && (sameSpot(old, d) || (!wasRested && stays(old))) ? old : d;
}

const rectBox = (el: Element | null | undefined): Box | null => {
  const r = el?.getBoundingClientRect();
  return r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
};
const boxOf = (id: string): Box | null => rectBox(document.getElementById(id));
/** The focused field, unless it is the companion's own. */
const focusedField = (): Element | null => {
  const el = document.activeElement;
  return el?.matches(FIELD) && !el.closest(`[${COMPANION_ATTR}]`) ? el : null;
};
/** A page full of controls marks its root with this: the avatar then keeps off every one of them. */
export const CLEAR_ATTR = "data-companion-clear";
/** Marks what may be covered in such a page only when no other place is left: a full-width row, a message. With "never" it is kept clear like a button. */
export const ROW_ATTR = "data-companion-row";
/** Marks a block of written words: each paragraph, list or table in it counts as a row, at the width it takes rather than the column's. */
export const TEXT_ATTR = "data-companion-text";
const PRESS = `a, button, summary, ${FIELD}`;
/** Rows by what they are: written words, and the tidying card (tidy.scene.tsx). */
const SOFT = `[${TEXT_ATTR}] > *, .tidy-card`;
/** Value of CLEAR_ATTR for the content of a floating panel: the avatar stands beside the panel, and only where the panel fills the window inside it. */
const BESIDE = "beside";
/** Whether the avatar fits next to `panel`; a phone's sheet leaves no room. */
export const leavesRoom = (panel: Box, size: number, vw: number): boolean => vw - panel.w >= size + 2 * EDGE_PX;
type Control = Box & { row: boolean };
const meets = (a: Box, b: Box): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
function controlsIn(root: Element | null): Control[] {
  const view = rectBox(root);
  const listed = new Map<Element, boolean>(); // a long chat: a list item scrolled out of `root` is not looked into
  const inSight = (el: Element): boolean => {
    const item = el.closest("li");
    if (!item || !view) return true;
    let seen = listed.get(item);
    if (seen === undefined) { const b = rectBox(item); listed.set(item, (seen = !!b && meets(b, view))); }
    return seen;
  };
  return [...(root?.querySelectorAll(`${PRESS}, [${ROW_ATTR}], ${SOFT}`) ?? [])]
    .filter((el) => !el.closest(`[${COMPANION_ATTR}]`) && inSight(el))
    .flatMap((el) => {
      const b = rectBox(el), mark = el.getAttribute(ROW_ATTR);
      return b ? [{ ...b, row: mark === "" || (mark === null && !el.matches(PRESS)) }] : [];
    });
}
/** The part of `area` inside the window, and the controls with any part in it: a scrolled page is taller than what is seen. */
function inWindow(area: Box | null, controls: Control[], vw: number, vh: number): { area: Box | null; controls: Control[] } {
  const seen = (b: Box) => meets(b, { x: 0, y: 0, w: vw, h: vh });
  const shown = controls.filter(seen);
  if (!area || !seen(area)) return { area: null, controls: shown };
  const x = Math.max(area.x, 0), y = Math.max(area.y, 0);
  return { area: { x, y, w: Math.min(area.x + area.w, vw) - x, h: Math.min(area.y + area.h, vh) - y }, controls: shown };
}
/** Where the avatar may stand and what it keeps off: an open panel or modal dialog first, else the marked page in front. */
export function clearArea(size: number): { area: Box | null; controls: Control[] } {
  const { area, controls } = markedArea(size);
  return inWindow(area, controls, innerWidth, innerHeight);
}
/** What is in front: the host, a floating panel's or unmarked modal's content, and the marked page on screen. */
function frontOf() {
  const host = companionHost(document);
  // A modal dialog that marks nothing is a panel as a whole (a confirm box, the Overview's drawer): its buttons must stay pressable.
  const modal = host.tagName === "DIALOG" && !host.querySelector(`[${CLEAR_ATTR}]`) ? host : null;
  const inner = modal ?? host.querySelector(`[${CLEAR_ATTR}=${BESIDE}]`);
  const page = [...host.querySelectorAll(`[${CLEAR_ATTR}=""]`)].find(onScreen) ?? null; // hidden chats stay mounted
  return { host, modal, inner, page };
}
function markedArea(size: number): { area: Box | null; controls: Control[] } {
  const { modal, inner, page } = frontOf();
  const panel = rectBox(inner?.closest("[role=dialog]") ?? inner);
  if (!panel) return { area: rectBox(page), controls: controlsIn(page) };
  if (!leavesRoom(panel, size, innerWidth)) return { area: panel, controls: controlsIn(inner) };
  const stack = modal ? null : stackBox(); // behind a modal the message box is inert
  return { area: { x: 0, y: 0, w: innerWidth, h: innerHeight }, controls: [{ ...panel, row: false }, ...(stack ? [{ ...stack, row: false }] : []), ...controlsIn(page)] };
}
/** What one check saw, for the next to compare with. */
export interface Seen { front: readonly unknown[]; field: Element | null; boxes: string }
/**
 * One check of the avatar's place: `next` turns the place it was dodged to into the new one. While what is shown moves or grows
 * (scrolling, a streaming answer) since `before`, the page's content does not move it: only the composer and a focused field do.
 * A first check, another page or panel in front and a newly focused field decide at once.
 */
export function checkSpot(base: Spot, size: number, before: Seen | null): { seen: Seen; next: (old: Spot | null, wasRested: boolean) => Spot | null } {
  const vw = innerWidth, vh = innerHeight;
  const { area, controls } = clearArea(size);
  const { host, inner, page } = frontOf();
  const stack = stackBox(), field = focusedField(), fieldBox = rectBox(field);
  const seen: Seen = { front: [host, inner, page], field, boxes: controls.map((c) => [c.x, c.y, c.w, c.h].map(Math.round).join()).join(";") };
  const moving = !!before && before.boxes !== seen.boxes && seen.front.every((x, i) => x === before.front[i]) && (!field || field === before.field);
  const aside = dodgeField(dodgeComposer(base, size, vw, vh, stack), size, vw, vh, fieldBox);
  const blocks = [...(stack ? [stack] : []), ...(fieldBox ? [fieldBox] : [])];
  const next = (old: Spot | null, wasRested: boolean): Spot | null => {
    if (moving && !wasRested) {
      if (blocks.every((b) => clearOf(old ?? base, size, vw, vh, b))) return old;
      return aside === base ? null : aside;
    }
    const d = dodgeControls(aside, size, vw, vh, area, controls);
    return nextSpot(old, base, d, wasRested, (at) => staysClear(at, size, vw, vh, area, [...controls, ...blocks]));
  };
  return { seen, next };
}
/** Marks the head of a sheet that does not scroll (side.panel: its title and close button). */
export const REST_ATTR = "data-companion-rest";
/** In a modal that fills the window: the head's free stretch, just left of its first control, where no scrolling moves anything.
 * Null when there is no such head or the avatar does not fit between the title's words and that control. */
export function restSpot(size: number): Spot | null {
  const host = companionHost(document);
  const sheet = host.tagName === "DIALOG" ? rectBox(host) : null;
  if (!sheet || leavesRoom(sheet, size, innerWidth)) return null;
  const head = host.querySelector(`[${REST_ATTR}]`);
  const box = rectBox(head);
  // A head partly outside the window is still sliding in: the next check finds it.
  if (!box || box.h < size || box.x < 0 || box.x + box.w > innerWidth || box.y < 0 || box.y + box.h > innerHeight) return null;
  const control = Math.min(...controlsIn(head).map((c) => c.x));
  const text = Math.max(box.x, ...[...head!.querySelectorAll("h2, p")].flatMap((el) => { const b = rectBox(el); return b ? [b.x + b.w] : []; }));
  if (!Number.isFinite(control) || control - text < size + 2 * GAP_PX) return null;
  return { right: innerWidth - control + GAP_PX, bottom: innerHeight - box.y - (box.h + size) / 2 };
}
const mainColumnRight = () => columnRight(boxOf(MAIN_ID), SIDE_PANEL_IDS.flatMap((id) => boxOf(id) ?? []));

/** The remembered place (else the first place beside the side panel), kept on screen and off the composer and the focused field; `begin` starts a drag, `moved` says the last press was one. */
function useSpot(size: number) {
  const { vw, vh } = useViewport();
  const [saved, setSaved] = useState<Spot | null>(readSpot);
  const [auto, setAuto] = useState<Spot>(DEFAULT_SPOT);
  const [dodged, setDodged] = useState<Spot | null>(null);
  const moved = useRef(false);
  const rested = useRef(false); // the place shown is a sheet head's: not one to hold once the sheet is gone
  const dragging = useRef(false); // a drag over a head leaves it until he lets go
  const base = clampSpot(saved ?? auto, size, vw, vh);
  useEffect(() => {
    let seen: Seen | null = null; // anew with base, size and window: the first check decides at once
    const check = () => {
      if (dragging.current) return;
      if (!saved) { const right = mainColumnRight(), a = gutterSpot(defaultSpot(innerWidth, right), size, innerWidth, innerHeight, right, stackBox()); setAuto((old) => (sameSpot(old, a) ? old : a)); }
      const rest = restSpot(size), wasRested = rested.current;
      rested.current = !!rest;
      if (rest) { seen = null; setDodged((old) => (old && sameSpot(old, rest) ? old : rest)); return; }
      const now = checkSpot(base, size, seen);
      seen = now.seen;
      setDodged((old) => now.next(old, wasRested));
    };
    check();
    const t = setInterval(check, DODGE_CHECK_MS);
    addEventListener("focusin", check); // a field focused under the avatar: move off it now, not a second later
    return () => { clearInterval(t); removeEventListener("focusin", check); };
  }, [base.right, base.bottom, size, vw, vh, saved === null]); // eslint-disable-line react-hooks/exhaustive-deps -- base is derived from these
  const begin = useCallback((e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY, spot: dodged ?? base };
    moved.current = false;
    let last = start.spot;
    const resting = restSpot(size) !== null; // in a sheet's head: the drag is not remembered, the next check puts it back
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (!moved.current && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      moved.current = true;
      last = clampSpot({ right: start.spot.right - dx, bottom: start.spot.bottom - dy }, size, innerWidth, innerHeight);
      dragging.current = resting;
      setDodged(resting ? last : null);
      if (!resting) setSaved(last);
    };
    const end = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      dragging.current = false;
      if (moved.current) dropSpot(last, resting);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
  }, [base, dodged, size]);
  return { spot: dodged ?? base, begin, moved, vh };
}

/** The status the avatar's label reads out. */
export function statusOf(c: Pick<AppConversation, "state" | "hearing" | "pause">): string {
  if (c.state === "off") return SAY().companion;
  return SAY().status(c.pause !== null ? SAY().sendingIn(c.pause) : liveLabel(c.state, c.hearing).replace(/…$/, "").toLowerCase());
}

/** The owner's live words while he speaks; none on the open chat (its composer shows them). */
export const liveWords = (c: Pick<AppConversation, "hearing" | "live">, onChat: boolean): string => (c.hearing && !onChat ? c.live : "");

/** The companion's root: a manual popover in the browser's top layer (above every z-index and a full-screen view), its popover defaults
 * (centered, bordered, full inset, clipped) reset; the z-index holds where popovers are missing. Clickable even when an ancestor turns
 * pointer events off. */
export const COMPANION_ROOT = `fixed inset-auto m-0 overflow-visible border-0 bg-transparent p-0 text-foreground pointer-events-auto ${Z.toast}`;

/** Elements that cannot hold the companion when they are the one shown full screen. */
const NOT_A_HOST = new Set(["CANVAS", "VIDEO", "IMG", "IFRAME"]);
/** Where the companion mounts so it stays on top and clickable: inside the element shown full screen (the browser's live view), else inside
 * the topmost modal `<dialog>` (everything outside one is inert, even the top layer), else the body. */
export function companionHost(doc: Pick<Document, "fullscreenElement" | "querySelectorAll" | "body">): HTMLElement {
  const full = doc.fullscreenElement;
  if (full && !NOT_A_HOST.has(full.tagName)) return full as HTMLElement;
  const modals = doc.querySelectorAll<HTMLDialogElement>("dialog:modal");
  return modals[modals.length - 1] ?? doc.body;
}

/** A picture fills the screen (a viewer, the picture editor): the companion would lie on it. */
export const pictureOpen = (doc: Pick<Document, "querySelector">): boolean => doc.querySelector(FULL_PICTURE_SELECTOR) !== null;

/** The companion's current host, followed as full screen and modal dialogs come and go; null while a picture fills the screen. */
function useHost(): HTMLElement | null {
  const [host, setHost] = useState(() => (pictureOpen(document) ? null : companionHost(document)));
  useEffect(() => {
    const again = () => { const h = pictureOpen(document) ? null : companionHost(document); setHost((old) => (old === h ? old : h)); };
    const watch = new MutationObserver(again); // a dialog's `open` flips, or an open one is removed
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    document.addEventListener("fullscreenchange", again);
    again();
    return () => { watch.disconnect(); document.removeEventListener("fullscreenchange", again); };
  }, []);
  return host;
}

/** Marks the header's manager button the companion minimizes into (presence.pill.tsx); the shrink animation flies toward it. */
export const COMPANION_DOCK_ATTR = "data-companion-dock";
const MINIMIZE_MS = 260;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What the radial menu offers now, in arc order. `pip`: whether a pop-out exists and is open. */
export function companionActions(conv: AppConversation, o: { micBusy: boolean; chatHref: string | null; pip: { supported: boolean; open: boolean }; togglePip: () => void; minimize: () => void }): MenuAction[] {
  const on = isRunning(conv);
  const target = targetOf(conv);
  const t = SAY();
  const a: MenuAction[] = [on
    ? { id: "talk", label: t.end, icon: PhoneOff, pressed: true, onSelect: stopConversation, keyId: "endConversation" }
    : { id: "talk", label: t.start, icon: Mic, disabled: !target || o.micBusy, onSelect: () => startConversation(target), keyId: "conversation",
      title: target ? undefined : t.startWhy }];
  if (conv.state === "paused") a.push({ id: "resume", label: t.resume, icon: Play, onSelect: resumeConversation, keyId: "conversation" });
  else if (on) a.push({ id: "pause", label: t.pause, title: t.pauseTip, icon: Pause, onSelect: pauseConversation, keyId: "conversation" });
  if (conv.pause !== null) a.push({ id: "send", label: t.sendNow, icon: Send, onSelect: sendNowConversation });
  const href = o.chatHref;
  if (href) a.push({ id: "chat", label: t.openChat, icon: MessageSquare, onSelect: () => { location.hash = href; } });
  if (o.pip.supported) a.push(o.pip.open ? { id: "pip", label: t.pipBack, icon: PictureInPicture, onSelect: o.togglePip } : { id: "pip", label: t.pipOut, icon: PictureInPicture2, onSelect: o.togglePip });
  a.push({ id: "minimize", label: t.minimize, title: t.minimizeTip, icon: Minimize2, onSelect: o.minimize });
  return a;
}

/** Shrinks `el` toward the header's dock button, then minimizes; at once under reduced motion or with no dock in sight. */
function flyToDock(el: HTMLElement | null): void {
  const done = () => setCompanionMinimized(true);
  const dock = [...document.querySelectorAll<HTMLElement>(`[${COMPANION_DOCK_ATTR}]`)].find((d) => d.offsetParent !== null);
  if (!el || !dock || reduced() || typeof el.animate !== "function") return done();
  const from = el.getBoundingClientRect(), to = dock.getBoundingClientRect();
  const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
  el.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(.2)`, opacity: 0 }], { duration: MINIMIZE_MS, easing: "ease-in", fill: "forwards" })
    .finished.then(done, done);
}

/** The avatar button: a click opens the menu, a drag moves it. */
function Avatar({ conv, size, label, open, onPress, onPointerDown }: { conv: AppConversation; size: number; label: string; open: boolean; onPress: () => void; onPointerDown?: (e: ReactPointerEvent) => void }) {
  const on = isRunning(conv);
  return (
    <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={onPress} onPointerDown={onPointerDown}
      className={`touch-none select-none rounded-full outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/60 ${on ? "bg-tone-info-bg/60" : ""}`}>
      <CompanionFace mood={moodOf(conv.state)} hearing={conv.hearing} size={size} />
    </button>
  );
}

/** Mounted once in the app shell: the floating companion, or its pop-out window; with neither, the notice for held words. */
export function CompanionLayer({ route }: { route: Route }) {
  const mode = useCompanionMode();
  const [greet, setGreet] = useState(false);
  const waiting = mode === "min" && awaitsVoice();
  useEffect(() => (waiting ? watchVoiceReady((late) => { if (openByReadiness() && late) setGreet(true); }) : undefined), [waiting]);
  useEffect(() => {
    if (!greet) return;
    const t = setTimeout(() => setGreet(false), GREET_MS);
    return () => clearTimeout(t);
  }, [greet]);
  return mode === "off" ? <HeldNotice /> : <Companion route={route} minimized={mode === "min"} greet={greet} onGreeted={() => setGreet(false)} />;
}

const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

function Companion({ route, minimized, greet, onGreeted }: { route: Route; minimized: boolean; greet: boolean; onGreeted: () => void }) {
  const rows = useManagerRows(); // kept fresh: `working` off the chat page comes from it
  const central = (rows && centralOf(rows)?.id) ?? null;
  useEffect(() => bindCentral(central), [central]); // Central, when there is one, is who the companion talks to
  const conv = useAppConversation();
  const pip = useCompanionPip();
  const { vw } = useViewport();
  const size = vw < PHONE_BELOW_PX ? PHONE_SIZE_PX : SIZE_PX;
  const { spot, begin, moved, vh } = useSpot(size);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  // The chat's own link (with its project) once it was open here; the bare chat id otherwise.
  const chat = isChatPath(route.path) ? route.params.get("chat") : null;
  const lastRoot = useRef<{ chat: string; root: string } | null>(null);
  const root = route.params.get("root");
  if (chat && root) lastRoot.current = { chat, root };
  const target = targetOf(conv);
  const chatHref = !target ? null : target === central ? centralHref(target) : hashHref("/workspace", { chat: target, ...(lastRoot.current?.chat === target ? { root: lastRoot.current.root } : {}) });
  const live = liveWords(conv, !!chat);
  const host = useHost();
  useLayoutEffect(() => { // into the top layer, and back on top of a view that went full screen after it
    const raise = () => { if (button.current?.isConnected) raiseRegion(button.current); };
    raise();
    document.addEventListener("fullscreenchange", raise);
    return () => document.removeEventListener("fullscreenchange", raise);
  }, [host, minimized, pip.win]);
  const label = statusOf(conv);
  const micBusy = usePlainMicBusy();
  const close = () => { setOpen(false); button.current?.querySelector<HTMLElement>("button[aria-haspopup]")?.focus(); }; // the avatar
  const actions = companionActions(conv, {
    micBusy, chatHref, pip: { supported: pip.supported, open: !!pip.win },
    togglePip: () => { void (pip.win ? pip.close() : pip.open()); },
    minimize: () => { setOpen(false); flyToDock(button.current); },
  }).map((a) => (a.id === "minimize" || a.id === "pip" ? a : { ...a, onSelect: () => { a.onSelect(); close(); } }));
  useEffect(() => { // a press outside closes the menu
    if (!open) return;
    const away = (e: PointerEvent) => { if (!(e.target instanceof Node && button.current?.contains(e.target))) setOpen(false); };
    addEventListener("pointerdown", away);
    return () => removeEventListener("pointerdown", away);
  }, [open]);
  // The root is marked COMPANION_ATTR, so the conversation's own Esc skips it: Esc closes the menu, else ends a running conversation.
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (open) { e.preventDefault(); close(); } else if (interruptConversation()) e.preventDefault(); // a reply playing: cut it, listen
    else if (isRunning(conv)) { e.preventDefault(); stopConversation(); }
  };
  // A tap while a reply plays cuts it and listens (T-877); otherwise it opens the menu.
  const press = () => { if (moved.current) { moved.current = false; return; } onGreeted(); if (!interruptConversation()) setOpen((o) => !o); };
  const below = spot.bottom > vh / 2; // high on the screen: the bubble and status pill sit below the face
  const touch = coarse();

  if (pip.win) return createPortal(
    <div {...{ [COMPANION_ATTR]: "" }} className="flex h-dvh flex-col items-center justify-end gap-2 bg-background p-3 text-foreground">
      <HeldPopOut>{live ? <SpeechBubble live={live} /> : <p className="text-xs text-muted-foreground">{label}</p>}</HeldPopOut>
      <CompanionFace mood={moodOf(conv.state)} hearing={conv.hearing} size={SIZE_PX} />
      <div className="flex gap-2">
        <button type="button" onClick={() => (isRunning(conv) ? stopConversation() : startConversation(target))} disabled={!isRunning(conv) && !target}
          className={`rounded-full border px-3 py-1 text-xs ${isRunning(conv) ? SELECTED : ""}`}>{isRunning(conv) ? SAY().endShort : SAY().talk}</button>
        <button type="button" onClick={pip.close} className="rounded-full border px-3 py-1 text-xs">{SAY().pipBack}</button>
      </div>
    </div>, pip.win.document.body);

  // In the header's managers menu until restored, or away while a picture fills the screen; the conversation stays bound to Central.
  // Without its balloon, words that were heard and not sent stand in a notice.
  if (minimized || !host) return <HeldNotice />;

  // The bubble and status pill hang off the face (absolute), so the face never moves when they come and go; past the arc while it is open.
  const offset = open ? (touch ? TOUCH_BUTTON_PX : BUTTON_PX) + 2 * GAP_PX : GAP_PX;
  return createPortal(
    <div ref={button} popover="manual" {...{ [COMPANION_ATTR]: "" }} onKeyDown={onKey} style={{ right: spot.right, bottom: spot.bottom, width: size, height: size }}
      className={COMPANION_ROOT}>
      <div style={below ? { top: size + offset } : { bottom: size + offset }} className={`absolute right-0 flex w-max ${below ? "flex-col" : "flex-col-reverse"} items-end gap-2`}>
        <StatusPill note={conv.note} />
        {!open && <SpeechBubble live={live} />}
      </div>
      <Avatar conv={conv} size={size} label={label} open={open} onPress={press} onPointerDown={begin} />
      <CompanionBalloon size={size} toward={spot.right + size / 2 < vw / 2 ? "left" : "right"} open={open} greet={greet} />
      <RadialMenu open={open} actions={actions} anchor={button} size={size} touch={touch} vw={vw} vh={vh} />
      <span className="sr-only" role="status" aria-live="polite">{conv.state === "off" ? "" : MOOD_SAY()[moodOf(conv.state)]}</span>
    </div>, host);
}
