import { maskText } from "../../claude/secret.mask.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import { PRIVATE_SELECTOR, SECRET_FIELD } from "./drive.private.ts";
import { chainOf, type DocLike, isPrivate, LABEL_MAX, nameOf, refOf, roleOf, SPOT_ROLE } from "./drive.read.ts";
import { EXCLUDED_SELECTOR } from "./selection.filter.ts";
import { readSelection } from "./selection.use.ts";

// T-857 (P3): the owner points back. Only a deliberate pick goes with a message as "Owner is pointing at": a text selection or an
// Alt-click, shown as a chip at the composer until it is sent or removed. A click in the last CLICK_FRESH_MS or a pointer resting
// for HOVER_HOLD_MS is only a guess ("may be"), sent when spoken words ask about something on screen (asksAboutScreen).
// Holding Alt is point mode: a reticle and the chip "Manager sees: <label>", and an Alt-click picks a thing without pressing it.
// Only refs, roles, labels and the route leave the tab: never a field's value, never a password, key or owner-only part.

export const CLICK_FRESH_MS = 20_000;
export const HOVER_HOLD_MS = 300;
/** Marks controls whose clicks are not pointing: their clicks and hovers are ignored. The mic, "End conversation" and the send buttons outside the composer carry it. */
export const FOCUS_SKIP_ATTR = "data-focus-skip";
/** The companion's own parts (conversation.app.ts COMPANION_ATTR; not imported: that module imports this one). */
const COMPANION_ATTR = "data-companion";
/** The chat composer's textarea id (workspace.composer.tsx COMPOSER_ID) and its box's class. */
const COMPOSER_ID = "workspace-composer";
const COMPOSER_CLASS = "group/composer";
/** A held guess (from speech start) is used by the send that follows within this time, else captured again. */
export const HELD_FOCUS_MS = 60_000;

export type FocusFrom = "selection" | "alt" | "click" | "hover";
/** What the owner points at, as the manager reads it. */
export type FocusContext = {
  ref: string; role: string; label: string; route: string; from: FocusFrom;
  /** The one chat this pick is for: no other chat shows it or sends it. */
  chat?: string;
  /** The item of "Waiting for you" it names, with the words its row shows. */
  need?: NeedTopic;
};
/** `last`: his earlier question about it and the answer; it goes with the next one and is never shown. */
export interface NeedTopic { item: NeedItem; title: string; detail?: string; last?: string }
/** The role of a pick that names something that waits for him. */
export const NEED_ROLE = "waiting item";
/** Point mode for the reticle: where the pointer is and what it names (null: nothing there to name). */
export type PointMode = { x: number; y: number; label: string | null };

type El = Element;
type Pick0 = { el: El; text?: string; from: FocusFrom };

const mask = (s: string): string => maskText(s, { prose: true }).text;
const clip = (s: string): string => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);
const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Whether el sits in a part the owner keeps to himself (or a private one), or in a control marked as not pointing. */
const skipped = (el: El): boolean => isPrivate(el) || chainOf(el).some((n) => n.drive === "owner") || hasSkip(el);
/** Inside a control for talking to the manager: marked to skip (the mic, a send button), the companion or the composer. */
function hasSkip(el: El): boolean {
  for (let p: El | null = el; p; p = p.parentElement) {
    if (p.getAttribute(FOCUS_SKIP_ATTR) !== null || p.getAttribute(COMPANION_ATTR) !== null || p.getAttribute("id") === COMPOSER_ID) return true;
    if ((p.getAttribute("class") ?? "").split(/\s+/).includes(COMPOSER_CLASS)) return true;
  }
  return false;
}

/** A field that holds a secret: a password input, or a field named or labelled for a key, token or password. */
function secretField(el: El, doc?: DocLike): boolean {
  if (el.tagName === "INPUT" && (el.getAttribute("type") ?? "").toLowerCase() === "password") return true;
  if (roleOf(el) !== "textbox") return false;
  return [nameOf(el, doc), el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("autocomplete")].some((s) => s && SECRET_FIELD.test(s));
}

/** The nearest element (el or a parent) a manager can name with a ref, or null. */
export function anchorOf(el: El | null, doc?: DocLike): El | null {
  for (let p = el; p; p = p.parentElement) if (refOf(p, doc)) return p;
  return null;
}

/** {ref, role, label} of what el points at; null when it names nothing, or is secret or owner-only. Labels are masked. */
export function describeFocus(el: El | null, doc?: DocLike): Omit<FocusContext, "route" | "from"> | null {
  if (!el || skipped(el) || secretField(el, doc)) return null;
  const at = anchorOf(el, doc);
  if (!at || secretField(at, doc)) return null;
  return { ref: mask(refOf(at, doc)!), role: roleOf(at) ?? SPOT_ROLE, label: clip(mask(nameOf(at, doc))) };
}

/** Keeps the last click and the current hover; pick() applies the priority. `now` is a seam for tests. */
export function createFocusTracker(now: () => number = Date.now) {
  let click: { el: El; at: number } | null = null;
  let hover: { el: El; at: number } | null = null;
  return {
    click(el: El | null) { if (el && !hasSkip(el)) click = { el, at: now() }; },
    /** The pointer is over `el` now; the hold time restarts when the named thing under it changes. */
    hover(el: El | null, doc?: DocLike) {
      const at = el && !hasSkip(el) ? anchorOf(el, doc) : null;
      if (at !== hover?.el) hover = at ? { el: at, at: now() } : null;
    },
    /** The guesses in priority order: a fresh click, a held hover. */
    candidates(): Pick0[] {
      const t = now();
      const out: Pick0[] = [];
      if (click && t - click.at <= CLICK_FRESH_MS) out.push({ el: click.el, from: "click" });
      if (hover && t - hover.at >= HOVER_HOLD_MS) out.push({ el: hover.el, from: "hover" });
      return out;
    },
  };
}

/** The first candidate that names something safe; a selection's label is the selected text (masked, cut). */
export function pickFocus(cands: readonly Pick0[], route: string, doc?: DocLike): FocusContext | null {
  for (const c of cands) {
    const d = describeFocus(c.el, doc);
    if (!d) continue;
    const label = c.text ? clip(mask(squash(c.text))) : d.label;
    return { ...d, ...(c.text ? { role: "text", label } : {}), route, from: c.from };
  }
  return null;
}

/** The line that goes with the owner's message, e.g. `Owner is pointing at: button "Save" on /settings/voice (ref button:Save)`;
 *  `sure` false words a guess as "may be". */
export const focusLine = (c: FocusContext, sure = true): string => `Owner ${sure ? "is" : "may be"} pointing at: ${c.role} "${c.label.replace(/"/g, "'")}" on ${c.route} (ref ${c.ref})`;

export { splitPointing } from "../../tasks/pointing.line.ts";

const ASKS_SCREEN = /\b(?:(?:yang|tombol|bagian|tab|kotak|menu|kartu|baris|angka|tulisan|gambar|ikon|halaman) ini|di ?sini|what(?: is|'s) this|this (?:button|part|one|section|card|row|tab|icon|number|field|page|menu|chart)|here)\b/i;
/** Whether spoken words clearly ask about something on screen; a lone "ini" or "itu" is too common to count. */
export const asksAboutScreen = (words: string): boolean => ASKS_SCREEN.test(words);

let tracker = createFocusTracker();
const modeSubs = new Set<(m: PointMode | null) => void>();
const routeNow = (): string => location.hash.replace(/^#/, "").split("?")[0] || "/";
const elementOf = (n: Node | null): El | null => (n ? (n.nodeType === Node.ELEMENT_NODE ? (n as El) : n.parentElement) : null);

/** Whether a selection holds any part of a private region, also when it only starts or ends there or spans it. */
export const reachesPrivate = (sel: Pick<Selection, "containsNode">, doc: Pick<Document, "querySelectorAll">): boolean =>
  Array.from(doc.querySelectorAll(PRIVATE_SELECTOR)).some((el) => sel.containsNode(el, true));

/** The page's text selection outside fields and private regions: readSelection's when it accepts it, else any selection outside an input. */
function selectionNow(): { el: El; text: string } | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || reachesPrivate(sel, document)) return null;
  const el = elementOf(sel.anchorNode);
  const text = readSelection()?.text ?? (el && !el.closest(EXCLUDED_SELECTOR) ? sel.toString().trim() : "");
  return el && text ? { el, text } : null;
}

/** The guess at what the owner looks at now (a fresh click, else a resting pointer); null outside a browser page. */
export function captureGuess(): FocusContext | null {
  if (typeof document === "undefined" || typeof location === "undefined") return null;
  return pickFocus(tracker.candidates(), routeNow(), document);
}

/** The owner's deliberate pick, waiting for his next message. */
let picked: FocusContext | null = null;
const pickSubs = new Set<() => void>();
export const getFocusPick = (): FocusContext | null => picked;
export function setFocusPick(next: FocusContext | null): void {
  if (next === picked) return;
  picked = next;
  pickSubs.forEach((f) => f());
}
export function onFocusPick(fn: () => void): () => void {
  pickSubs.add(fn);
  return () => void pickSubs.delete(fn);
}

/** Points at a request from the progress card: it goes with his next message like any deliberate pick, replacing the one before. */
export function pickTask(requestId: number, title: string): void {
  setFocusPick({ ref: `task:T-${requestId}`, role: "task", label: clip(mask(squash(title))), route: routeNow(), from: "alt" });
}

/** Points at something that waits for him, in `chat` only. With a task number the pick names that task, so his words join it.
 *  Its title stays whole (the host already bounds it): the box cuts what it has no room for. */
export function pickNeed(need: NeedTopic, chat: string): void {
  const { key, taskId } = need.item;
  setFocusPick({ ref: taskId === null ? mask(squash(`need:${key}`)) : `task:T-${taskId}`, role: NEED_ROLE, label: mask(squash(need.title)), route: routeNow(), from: "alt", chat, need });
}

/** The pick as `chat` has it: null when it is for another chat. */
export const pickIn = (pick: FocusContext | null, chat: string | undefined): FocusContext | null => (pick?.chat && chat && pick.chat !== chat ? null : pick);

let held: { guess: FocusContext | null; at: number } | null = null;
let capture: () => FocusContext | null = captureGuess;

/** Test seam: what hold and take capture as the guess (null: the page's real one). */
export function setFocusCapture(fn: (() => FocusContext | null) | null): void {
  capture = fn ?? captureGuess;
  held = null;
}

/** Keeps the guess as he starts speaking, for the send at the end of the turn (he may look elsewhere while talking). */
export function holdFocus(now = Date.now()): void {
  held = { guess: capture(), at: now };
}

/** The line for the message being sent, or undefined: the deliberate pick (used once), else for `spoken` words that ask about the
 *  screen the guess held at speech start (if fresh, else captured now), worded "may be". A pick for another chat than `chat` stays. */
export function takeFocusLine(words: string, spoken: boolean, now = Date.now(), chat?: string): string | undefined {
  const pick = pickIn(picked, chat);
  if (pick) setFocusPick(null);
  const h = spoken ? held : null;
  if (spoken) held = null;
  if (pick) return focusLine(pick);
  if (!spoken || !asksAboutScreen(words)) return undefined;
  const guess = h && now - h.at <= HELD_FOCUS_MS ? h.guess : capture();
  return guess ? focusLine(guess, false) : undefined;
}

/** Point mode updates (Alt held) for the reticle; returns the unsubscribe. */
export function onPointMode(fn: (m: PointMode | null) => void): () => void {
  modeSubs.add(fn);
  return () => void modeSubs.delete(fn);
}

/** Listens for clicks, hovers and Alt on the page; returns the cleanup. Mounted once by the drive layer. */
export function trackFocus(doc: Document = document): () => void {
  tracker = createFocusTracker();
  let alt = false;
  let last = { x: 0, y: 0 };
  const emit = (m: PointMode | null) => modeSubs.forEach((f) => f(m));
  const show = (target: El | null) => emit({ ...last, label: describeFocus(target, doc)?.label ?? null });
  const onMove = (e: PointerEvent) => {
    last = { x: e.clientX, y: e.clientY };
    tracker.hover(e.target as El | null, doc);
    if (alt) show(e.target as El | null);
  };
  const onClick = (e: MouseEvent) => {
    const target = e.target as El | null;
    // Point mode: the Alt-click picks the thing, it does not press it (nor download a link).
    if (e.altKey) {
      e.preventDefault(); e.stopPropagation();
      const c = target && pickFocus([{ el: target, from: "alt" }], routeNow(), doc);
      if (c) setFocusPick(c);
      return;
    }
    tracker.click(target);
    // A click elsewhere that leaves nothing selected means he moved on from the selected text.
    if (picked?.from === "selection" && target && !hasSkip(target) && !selectionNow()) setFocusPick(null);
  };
  // Remembered as it is made: moving to the composer collapses the page's selection before he sends.
  const onSelect = () => {
    const s = selectionNow();
    if (s && !hasSkip(s.el)) setFocusPick(pickFocus([{ ...s, from: "selection" }], routeNow(), doc));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Alt" && e.type === "keydown") off(); // Alt with another key is a shortcut (⌥V), not pointing
    if (e.key !== "Alt" || e.repeat) return;
    alt = e.type === "keydown";
    if (alt) show(doc.elementFromPoint(last.x, last.y)); else emit(null);
  };
  const off = () => { if (alt) { alt = false; emit(null); } };
  doc.addEventListener("pointermove", onMove, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("keyup", onKey, true);
  doc.addEventListener("selectionchange", onSelect);
  addEventListener("blur", off);
  return () => {
    doc.removeEventListener("selectionchange", onSelect);
    doc.removeEventListener("pointermove", onMove, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("keyup", onKey, true);
    removeEventListener("blur", off);
    off();
  };
}
