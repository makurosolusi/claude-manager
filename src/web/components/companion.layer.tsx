import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { CompanionFace, MOOD_SAY, moodOf, SpeechBubble } from "@/components/companion.avatar.tsx";
import { useSubtitlesPref } from "@/components/subtitle.bar.tsx";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { useCompanionPip } from "@/lib/companion.pip.ts";
import { DOCK_ID } from "@/lib/workspace.layout.ts";
import { centralOf } from "@/lib/central.ts";
import { bindCentral, COMPANION_ATTR, dismissConversationNote, interruptConversation, isRunning, pauseConversation, resumeConversation, sendNowConversation, startConversation, stopConversation, targetOf, useAppConversation, type AppConversation } from "@/lib/conversation.app.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import { liveLabel } from "@/components/conversation.button.tsx";
import { hashHref, type Route } from "@/lib/hash.route.ts";
import { Z } from "@/lib/layers.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useViewport } from "@/lib/notes.float.use.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { useSubtitle, type SubtitleLine, type SubtitleState } from "@/lib/subtitle.store.ts";

// The floating manager companion (T-857): on every page, draggable, its place remembered. Click it for its panel (start or end the
// conversation, resume, open the chat, pop out, hide); Esc closes the panel. Its speech bubble shows the sentence being read on pages
// without the chat's subtitle bar; on the open chat the bar shows it instead, so the two never show at once.

export const COMPANION_KEY = "cm.voice.companion";
export const COMPANION_EVENT = "cm-voice-companion-pref";
const POS_KEY = "cm-companion-pos";
/** The chat's whole bottom block (workspace.active.tsx; the new chat's hint strip to composer, workspace.new.tsx): banners, strips, cards and the composer. The companion must not cover any of it. */
export const COMPOSER_STACK_SELECTOR = "[data-composer-stack]";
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

/** The per-browser Companion setting: on unless turned off here. */
export function companionOn(store?: Pick<Storage, "getItem">): boolean {
  try { return (store ?? localStorage).getItem(COMPANION_KEY) !== "off"; } catch { return true; } // storage off (private mode): the default
}
export function setCompanionOn(on: boolean, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(COMPANION_KEY, on ? "on" : "off"); } catch { /* storage blocked: the choice holds for this page view only */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(COMPANION_EVENT));
}
export function useCompanionPref(): boolean {
  const [on, setOn] = useState(companionOn);
  useEffect(() => {
    const again = () => setOn(companionOn());
    window.addEventListener(COMPANION_EVENT, again);
    return () => window.removeEventListener(COMPANION_EVENT, again);
  }, []);
  return on;
}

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
/** Keeps the whole avatar on screen. */
export const clampSpot = (s: Spot, size: number, vw: number, vh: number): Spot =>
  ({ right: within(s.right, EDGE_PX, vw - size - EDGE_PX), bottom: within(s.bottom, EDGE_PX, vh - size - EDGE_PX) });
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

/** Right edge of the main content column: #main's, cut at the left edge of an open right-side panel. A panel starting in the column's left half fills it (a full-page view), so it does not count. */
export function columnRight(main: Box | null, panels: readonly Box[]): number | null {
  if (!main) return null;
  const mid = main.x + main.w / 2;
  return panels.reduce((r, p) => (p.w > 0 && p.x > mid ? Math.min(r, p.x) : r), main.x + main.w);
}

/** The first place (nothing remembered): bottom right of the main content column (`right` its right edge), above the composer. */
export const defaultSpot = (vw: number, right: number | null): Spot =>
  right === null ? DEFAULT_SPOT : { ...DEFAULT_SPOT, right: Math.max(DEFAULT_SPOT.right, vw - right + DEFAULT_SPOT.right) };

/** The place the owner dragged it to, or null (never moved: the first place follows the page). */
export function readSpot(store?: Pick<Storage, "getItem">): Spot | null {
  try {
    const v = JSON.parse((store ?? localStorage).getItem(POS_KEY) ?? "null") as Partial<Spot> | null;
    if (v && Number.isFinite(v.right) && Number.isFinite(v.bottom)) return { right: v.right!, bottom: v.bottom! };
  } catch { /* unreadable or blocked storage: the default place */ }
  return null;
}
const writeSpot = (s: Spot) => { try { localStorage.setItem(POS_KEY, JSON.stringify(s)); } catch { /* storage blocked: the place holds for this page view only */ } };

const rectBox = (el: Element | null | undefined): Box | null => {
  const r = el?.getBoundingClientRect();
  return r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
};
const boxOf = (id: string): Box | null => rectBox(document.getElementById(id));
const stackBox = (): Box | null => rectBox(document.querySelector(COMPOSER_STACK_SELECTOR));
/** The focused field, unless it is the companion's own. */
const focusedBox = (): Box | null => {
  const el = document.activeElement;
  return el instanceof HTMLElement && el.matches(FIELD) && !el.closest(`[${COMPANION_ATTR}]`) ? rectBox(el) : null;
};
const mainColumnRight = () => columnRight(boxOf(MAIN_ID), SIDE_PANEL_IDS.flatMap((id) => boxOf(id) ?? []));

/** The remembered place (else the first place beside the side panel), kept on screen and off the composer and the focused field; `begin` starts a drag, `moved` says the last press was one. */
function useSpot(size: number) {
  const { vw, vh } = useViewport();
  const [saved, setSaved] = useState<Spot | null>(readSpot);
  const [auto, setAuto] = useState<Spot>(DEFAULT_SPOT);
  const [dodged, setDodged] = useState<Spot | null>(null);
  const moved = useRef(false);
  const base = clampSpot(saved ?? auto, size, vw, vh);
  useEffect(() => {
    const check = () => {
      if (!saved) { const right = mainColumnRight(), a = gutterSpot(defaultSpot(innerWidth, right), size, innerWidth, innerHeight, right, stackBox()); setAuto((old) => (sameSpot(old, a) ? old : a)); }
      const d = dodgeField(dodgeComposer(base, size, innerWidth, innerHeight, stackBox()), size, innerWidth, innerHeight, focusedBox());
      setDodged((old) => (d === base ? null : old && sameSpot(old, d) ? old : d));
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
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (!moved.current && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      moved.current = true;
      last = clampSpot({ right: start.spot.right - dx, bottom: start.spot.bottom - dy }, size, innerWidth, innerHeight);
      setDodged(null);
      setSaved(last);
    };
    const end = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      if (moved.current) writeSpot(last);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
  }, [base, dodged, size]);
  return { spot: dodged ?? base, begin, moved, vh };
}

/** The status the avatar's label reads out. */
export function statusOf(c: Pick<AppConversation, "state" | "hearing" | "pause">): string {
  if (c.state === "off") return "Companion";
  return `Companion, ${c.pause !== null ? `sending in ${c.pause}` : liveLabel(c.state, c.hearing).replace(/…$/, "").toLowerCase()}`;
}

/** The sentence the bubble shows: none on the open chat (its subtitle bar shows it), when subtitles are off or hidden, or when none plays. */
export const bubbleLine = (s: SubtitleState, subtitlesOn: boolean, onChat: boolean): SubtitleLine | null =>
  subtitlesOn && !s.hidden && !onChat ? s.cur : null;

const ITEM ="flex min-h-9 w-full items-center rounded-md px-2.5 text-left text-sm outline-hidden hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-sm:min-h-11";

/** The companion's panel: what can be done from it now. */
function Panel({ conv, chatHref, pip, onClose }: { conv: AppConversation; chatHref: string | null; pip: ReturnType<typeof useCompanionPip>; onClose: () => void }) {
  const micBusy = usePlainMicBusy();
  const on = isRunning(conv);
  const target = targetOf(conv);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  return (
    <div role="menu" aria-label="Companion" {...{ [COMPANION_ATTR]: "" }} className="flex w-60 flex-col gap-0.5 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg">
      <button ref={first} type="button" role="menuitem" disabled={!on && (!target || micBusy)} aria-pressed={on}
        onClick={() => { if (on) stopConversation(); else startConversation(target); }} className={`${ITEM} ${on ? SELECTED : ""}`}>
        {on ? "End conversation (Esc)" : "Start conversation"}
      </button>
      {!target && <p className="px-2.5 py-1 text-xs text-muted-foreground">Open a chat first: the companion talks with its manager.</p>}
      {conv.state === "paused"
        ? <button type="button" role="menuitem" onClick={resumeConversation} className={ITEM}>Resume listening</button>
        : on && <button type="button" role="menuitem" onClick={pauseConversation} title="Stop sending for now; nothing you say is sent until you resume" className={ITEM}>Pause</button>}
      {conv.pause !== null && <button type="button" role="menuitem" onClick={sendNowConversation} className={ITEM}>Send now</button>}
      {chatHref && <a role="menuitem" href={chatHref} onClick={onClose} className={ITEM}>Open chat</a>}
      {pip.supported && <button type="button" role="menuitem" onClick={() => { onClose(); void (pip.win ? pip.close() : pip.open()); }} className={ITEM}>{pip.win ? "Back into the page" : "Pop out (stays on top)"}</button>}
      <button type="button" role="menuitem" onClick={() => setCompanionOn(false)} className={ITEM}>Hide companion</button>
      {conv.note && (
        <p role="status" className="flex items-start gap-2 border-t px-2.5 pt-1.5 text-xs text-muted-foreground">
          <span className="flex-1">{conv.note.text}{conv.note.href && <> <a href={conv.note.href} className="underline">Open Settings › Voice</a></>}</span>
          <button type="button" aria-label="Dismiss" onClick={dismissConversationNote} className="rounded-sm px-1 hover:bg-accent">✕</button>
        </p>
      )}
    </div>
  );
}

/** The avatar button: a click opens the panel, a drag moves it. */
function Avatar({ conv, size, label, open, onPress, onPointerDown }: { conv: AppConversation; size: number; label: string; open: boolean; onPress: () => void; onPointerDown?: (e: ReactPointerEvent) => void }) {
  const on = isRunning(conv);
  return (
    <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={onPress} onPointerDown={onPointerDown}
      className={`touch-none select-none rounded-full outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/60 ${on ? "bg-tone-info-bg/60" : ""}`}>
      <CompanionFace mood={moodOf(conv.state)} hearing={conv.hearing} size={size} />
    </button>
  );
}

/** Mounted once in the app shell: the floating companion, or its pop-out window. */
export function CompanionLayer({ route }: { route: Route }) {
  const shown = useCompanionPref();
  return shown ? <Companion route={route} /> : null;
}

function Companion({ route }: { route: Route }) {
  const rows = useManagerRows(); // kept fresh: `working` off the chat page comes from it
  const central = (rows && centralOf(rows)?.id) ?? null;
  useEffect(() => bindCentral(central), [central]); // Central, when there is one, is who the companion talks to
  const conv = useAppConversation();
  const sub = useSubtitle();
  const subsOn = useSubtitlesPref();
  const pip = useCompanionPip();
  const { vw } = useViewport();
  const size = vw < PHONE_BELOW_PX ? PHONE_SIZE_PX : SIZE_PX;
  const { spot, begin, moved, vh } = useSpot(size);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  // The chat's own link (with its project) once it was open here; the bare chat id otherwise.
  const chat = route.path === "/workspace" ? route.params.get("chat") : null;
  const lastRoot = useRef<{ chat: string; root: string } | null>(null);
  const root = route.params.get("root");
  if (chat && root) lastRoot.current = { chat, root };
  const target = targetOf(conv);
  const chatHref = target ? hashHref("/workspace", { chat: target, ...(lastRoot.current?.chat === target ? { root: lastRoot.current.root } : {}) }) : null;
  // The open chat's subtitle bar shows the sentence there; elsewhere the bubble does.
  const said = bubbleLine(sub, subsOn, !!chat);
  const live = conv.hearing && !chat ? conv.live : "";
  const label = statusOf(conv);
  const close = () => { setOpen(false); button.current?.querySelector("button")?.focus(); };
  // The root is marked COMPANION_ATTR, so the conversation's own Esc skips it: Esc closes the panel, else ends a running conversation.
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (open) { e.preventDefault(); close(); } else if (interruptConversation()) e.preventDefault(); // a reply playing: cut it, listen
    else if (isRunning(conv)) { e.preventDefault(); stopConversation(); }
  };
  // A tap while a reply plays cuts it and listens (T-877); otherwise it opens the panel.
  const press = () => { if (moved.current) { moved.current = false; return; } if (!interruptConversation()) setOpen((o) => !o); };
  const below = spot.bottom > vh / 2; // high on the screen: the bubble and panel open below the face

  if (pip.win) return createPortal(
    <div {...{ [COMPANION_ATTR]: "" }} className="flex h-dvh flex-col items-center justify-end gap-2 bg-background p-3 text-foreground">
      {said || live ? <SpeechBubble cur={said} live={live} /> : <p className="text-xs text-muted-foreground">{label}</p>}
      <CompanionFace mood={moodOf(conv.state)} hearing={conv.hearing} size={SIZE_PX} />
      <div className="flex gap-2">
        <button type="button" onClick={() => (isRunning(conv) ? stopConversation() : startConversation(target))} disabled={!isRunning(conv) && !target}
          className={`rounded-full border px-3 py-1 text-xs ${isRunning(conv) ? SELECTED : ""}`}>{isRunning(conv) ? "End" : "Talk"}</button>
        <button type="button" onClick={pip.close} className="rounded-full border px-3 py-1 text-xs">Back into the page</button>
      </div>
    </div>, pip.win.document.body);

  return (
    <div ref={button} {...{ [COMPANION_ATTR]: "" }} onKeyDown={onKey} style={{ right: spot.right, bottom: spot.bottom }}
      className={`fixed ${Z.sticky} flex ${below ? "flex-col-reverse" : "flex-col"} items-end gap-2`}>
      {open ? <Panel conv={conv} chatHref={chatHref} pip={pip} onClose={() => setOpen(false)} />
        : (said || live) && <SpeechBubble cur={said} live={live} />}
      <Avatar conv={conv} size={size} label={label} open={open} onPress={press} onPointerDown={begin} />
      <span className="sr-only" role="status" aria-live="polite">{conv.state === "off" ? "" : MOOD_SAY[moodOf(conv.state)]}</span>
    </div>
  );
}

const entry = ENTRIES.find((e) => e.id === "voice-companion")!;

/** Settings › Voice: the Companion switch (on by default; kept in this browser only). */
export function CompanionSetting() {
  const name = useId();
  const on = useCompanionPref();
  return (
    <SettingGroup title="Companion">
      <SettingBlock entry={entry}>
        <input id={name} type="checkbox" role="switch" aria-label={entry.label} className="size-4 max-sm:size-6" checked={on} onChange={(e) => setCompanionOn(e.target.checked)} />
      </SettingBlock>
    </SettingGroup>
  );
}
