import { maskText } from "../../claude/secret.mask.ts";
import { SECRET_FIELD } from "./drive.guard.ts";
import { chainOf, type DocLike, LABEL_MAX, nameOf, refOf, roleOf, SPOT_ROLE } from "./drive.target.ts";
import { EXCLUDED_SELECTOR } from "./selection.filter.ts";
import { readSelection } from "./selection.use.ts";

// T-857 (P3): the owner points back. When he starts speaking or sends a message, captureFocus() says what he is looking at:
// his text selection, else what he clicked in the last CLICK_FRESH_MS, else what the pointer has rested on for HOVER_HOLD_MS.
// Holding Alt is point mode: a reticle and the chip "Manager sees: <label>", and an Alt-click picks a thing without pressing it.
// Only refs, roles, labels and the route leave the tab: never a field's value, never a password, key or owner-only part.

export const CLICK_FRESH_MS = 20_000;
export const HOVER_HOLD_MS = 300;
/** Marks controls whose clicks are not pointing: their clicks and hovers are ignored. */
export const FOCUS_SKIP_ATTR = "data-focus-skip";
/** The companion's own parts (conversation.app.ts COMPANION_ATTR; not imported: that module imports this one). */
const COMPANION_ATTR = "data-companion";
/** The chat composer's textarea id (workspace.composer.tsx COMPOSER_ID) and its box's class. */
const COMPOSER_ID = "workspace-composer";
const COMPOSER_CLASS = "group/composer";
/** Names of the mic and conversation buttons (mic.button.tsx, conversation.button.tsx) and the composer's send buttons. */
const TALK_LABELS = new Set(["Talk", "Stop and write it down", "Conversation", "End conversation", "Send", "Send message"]);
/** A held capture (from speech start) is used by the send that follows within this time, else captured again. */
export const HELD_FOCUS_MS = 60_000;

export type FocusFrom = "selection" | "click" | "hover";
/** What the owner points at, as the manager reads it. */
export type FocusContext = { ref: string; role: string; label: string; route: string; from: FocusFrom };
/** Point mode for the reticle: where the pointer is and what it names (null: nothing there to name). */
export type PointMode = { x: number; y: number; label: string | null };

type El = Element;
type Pick0 = { el: El; text?: string; from: FocusFrom };

const mask = (s: string): string => maskText(s, { prose: true }).text;
const clip = (s: string): string => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);
const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Whether el sits in a part the owner keeps to himself, or in a control marked as not pointing. */
const skipped = (el: El): boolean => chainOf(el).some((n) => n.drive === "owner") || hasSkip(el);
/** Inside a control for talking to the manager: marked to skip, the companion, the composer, or a mic or send button. */
function hasSkip(el: El): boolean {
  for (let p: El | null = el; p; p = p.parentElement) {
    if (p.getAttribute(FOCUS_SKIP_ATTR) !== null || p.getAttribute(COMPANION_ATTR) !== null || p.getAttribute("id") === COMPOSER_ID) return true;
    if ((p.getAttribute("class") ?? "").split(/\s+/).includes(COMPOSER_CLASS)) return true;
    if (p.tagName === "BUTTON" && TALK_LABELS.has(p.getAttribute("aria-label") ?? "")) return true;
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
    /** Candidates in priority order: the selection, a fresh click, a held hover. */
    candidates(selection: { el: El; text: string } | null): Pick0[] {
      const t = now();
      const out: Pick0[] = [];
      if (selection) out.push({ el: selection.el, text: selection.text, from: "selection" });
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

/** The line that goes with the owner's message, e.g. `Owner is pointing at: button "Save" on /settings/voice (ref button:Save)`. */
export const focusLine = (c: FocusContext): string => `Owner is pointing at: ${c.role} "${c.label.replace(/"/g, "'")}" on ${c.route} (ref ${c.ref})`;

let tracker = createFocusTracker();
const modeSubs = new Set<(m: PointMode | null) => void>();
const routeNow = (): string => location.hash.replace(/^#/, "").split("?")[0] || "/";
const elementOf = (n: Node | null): El | null => (n ? (n.nodeType === Node.ELEMENT_NODE ? (n as El) : n.parentElement) : null);

/** The page's text selection outside fields: readSelection's when it accepts it, else any selection outside an input. */
function selectionNow(): { el: El; text: string } | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed) return null;
  const el = elementOf(sel.anchorNode);
  const text = readSelection()?.text ?? (el && !el.closest(EXCLUDED_SELECTOR) ? sel.toString().trim() : "");
  return el && text ? { el, text } : null;
}

/** What the owner points at now (call it when he starts speaking or sends a message), or null; null outside a browser page. */
export function captureFocus(): FocusContext | null {
  if (typeof document === "undefined" || typeof location === "undefined" || typeof getSelection !== "function") return null;
  return pickFocus(tracker.candidates(selectionNow()), routeNow(), document);
}

/** captureFocus() as the line for sendWorkspaceMessage's `context`, or undefined when he points at nothing. */
export function captureFocusLine(): string | undefined {
  const c = captureFocus();
  return c ? focusLine(c) : undefined;
}

let held: { line: string | undefined; at: number } | null = null;
let capture: () => string | undefined = captureFocusLine;

/** Test seam: what hold and take capture (null: the page's real focus). */
export function setFocusCapture(fn: (() => string | undefined) | null): void {
  capture = fn ?? captureFocusLine;
  held = null;
}

/** Keeps what he points at as he starts speaking, for the send at the end of the turn (he may look elsewhere while talking). */
export function holdFocus(now = Date.now()): void {
  held = { line: capture(), at: now };
}

/** The line for the message being sent: the one held at speech start (if fresh), else captured now. Clears the hold. */
export function takeFocusLine(now = Date.now()): string | undefined {
  const h = held;
  held = null;
  return h && now - h.at <= HELD_FOCUS_MS ? h.line : capture();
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
    tracker.click(e.target as El | null);
    // Point mode: the Alt-click picks the thing, it does not press it (nor download a link).
    if (e.altKey) { e.preventDefault(); e.stopPropagation(); }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Alt" || e.repeat) return;
    alt = e.type === "keydown";
    if (alt) show(doc.elementFromPoint(last.x, last.y)); else emit(null);
  };
  const off = () => { if (alt) { alt = false; emit(null); } };
  doc.addEventListener("pointermove", onMove, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("keyup", onKey, true);
  addEventListener("blur", off);
  return () => {
    doc.removeEventListener("pointermove", onMove, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("keyup", onKey, true);
    removeEventListener("blur", off);
    off();
  };
}
