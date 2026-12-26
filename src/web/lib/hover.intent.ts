// When a hover card opens and closes (docs/plans/hover-cards.md section 4). Listeners are delegated on one container, so no
// row re-renders on hover. Clicks and taps are never touched: nothing here prevents or stops a pointer event.
import { takeEscape } from "./escape.ts";

export const OPEN_MS = 400;
/** Moving on from an open card: the next one comes faster. */
export const NEXT_MS = 100;
export const CLOSE_MS = 200;

const TARGETS = 'a[href^="http"],[data-card]';
/** The caret under a reply that is still being written (`Prose`). */
const STREAM_CARET = ":scope > p.-mt-3 > span";

export interface HoverIntent<T> {
  readonly shown: T | null;
  /** The pointer is on `target`. */
  enter(target: T): void;
  /** The pointer or the focus left the target or the card. */
  leave(): void;
  /** The pointer or the focus is in the card. */
  stay(): void;
  /** At once (keyboard focus). */
  open(target: T): void;
  /** Closes, and keeps the same target quiet until the pointer has left it (a press, Esc, a menu). */
  dismiss(): void;
  /** Drops every timer and closes. */
  close(): void;
}

export function hoverIntent<T>(show: (target: T | null) => void): HoverIntent<T> {
  let shown: T | null = null;
  let over: T | null = null;
  let muted: T | null = null;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;
  const set = (next: T | null) => { if (next !== shown) show((shown = next)); };
  const stop = () => {
    clearTimeout(opening);
    clearTimeout(closing);
  };
  const close = () => { stop(); over = null; set(null); };
  return {
    get shown() { return shown; },
    enter(target) {
      if (target === muted) return;
      muted = null;
      clearTimeout(closing);
      if (target === over) return;
      over = target;
      clearTimeout(opening);
      if (target !== shown) opening = setTimeout(() => set(target), shown ? NEXT_MS : OPEN_MS);
    },
    leave() {
      stop();
      over = muted = null;
      if (shown) closing = setTimeout(() => set(null), CLOSE_MS);
    },
    stay: stop,
    open(target) { stop(); over = target; muted = null; set(target); },
    dismiss() { const at = over ?? shown; close(); muted = at; },
    close,
  };
}

/** What under `node` gets a card: none inside an open list or menu, under its own open menu, or in a reply still being written. */
export function hoverTarget(node: EventTarget | null, root: HTMLElement): HTMLElement | null {
  const el = (node as Element | null)?.closest?.<HTMLElement>(TARGETS);
  if (!el || !root.contains(el) || el.getAttribute("aria-expanded") === "true") return null;
  const layer = el.closest("[popover]");
  if (layer && root.contains(layer)) return null;
  for (let up = el.parentElement; up && up !== root; up = up.parentElement) if (up.querySelector(STREAM_CARET)) return null;
  return el;
}

export interface HoverEnv {
  /** The open card's element, null while none is drawn. */
  card: () => HTMLElement | null;
  /** A target was pointed at: get the card's code. */
  wanted: () => void;
  doc?: Document;
  win?: Window;
}

/** Wires the container and the page to `intent`. Returns the cleanup. */
export function bindHover(root: HTMLElement, intent: HoverIntent<HTMLElement>, { card, wanted, doc = document, win = window }: HoverEnv): () => void {
  const inCard = (node: EventTarget | null) => !!node && !!card()?.contains(node as Node);
  const offs: (() => void)[] = [];
  const on = <E extends Event>(at: EventTarget, type: string, run: (e: E) => void, capture = false) => {
    at.addEventListener(type, run as EventListener, capture);
    offs.push(() => at.removeEventListener(type, run as EventListener, capture));
  };
  on<PointerEvent>(root, "pointerover", (e) => {
    if (e.pointerType !== "mouse") return;
    const target = hoverTarget(e.target, root);
    if (!target) return;
    wanted();
    intent.enter(target);
  });
  on<PointerEvent>(root, "pointerout", (e) => {
    if (e.pointerType !== "mouse") return;
    const target = hoverTarget(e.target, root);
    if (target && hoverTarget(e.relatedTarget, root) !== target) intent.leave();
  });
  on<FocusEvent>(root, "focusin", (e) => {
    const target = hoverTarget(e.target, root);
    // The sources chip opens its own list with Enter.
    if (!target || target.getAttribute("data-card") === "sources" || !target.matches(":focus-visible")) return;
    wanted();
    intent.open(target);
  });
  on<FocusEvent>(root, "focusout", (e) => { if (hoverTarget(e.target, root) && !inCard(e.relatedTarget)) intent.leave(); });
  on(doc, "pointerdown", (e) => { if (!inCard(e.target)) intent.dismiss(); }, true);
  on<KeyboardEvent>(doc, "keydown", (e) => {
    if (!card() || !takeEscape(e, false)) return;
    e.stopPropagation();
    intent.dismiss();
  }, true);
  on<ToggleEvent>(doc, "toggle", (e) => { if (e.newState === "open" && e.target !== card()) intent.dismiss(); }, true);
  on(doc, "selectionchange", () => {
    const selection = doc.getSelection();
    if (selection && !selection.isCollapsed && !inCard(selection.anchorNode)) intent.dismiss();
  });
  on(win, "scroll", (e) => { if (!inCard(e.target)) intent.close(); }, true);
  on(win, "resize", () => intent.close());
  return () => {
    for (const off of offs) off();
    intent.close();
  };
}
