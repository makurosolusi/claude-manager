// The one rule for Esc: it does the smallest thing first. Whoever closes something with an Esc marks it used (`takeEscape`, or
// preventDefault), a used Esc does nothing else, and only an Esc nobody used reaches `onFreeEscape` (the message box: stop the work).

/** What the rule reads of a keydown (a DOM event, or a React one). */
export interface EscKey {
  key: string; defaultPrevented: boolean; preventDefault: () => void;
  repeat?: boolean; isComposing?: boolean; keyCode?: number; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean;
}

/** A second Esc this soon after one that closed something is the same wish ("close it"), pressed twice. */
export const DOUBLE_ESC_MS = 500;
/** keyCode of a key an input method is using. */
const IME_KEY_CODE = 229;

/** One fresh Esc nobody used: not a held key's repeat, not with a modifier, and not one that ends a word an input method is composing. */
export const freshEscape = (e: Omit<EscKey, "preventDefault">): boolean =>
  e.key === "Escape" && !e.defaultPrevented && !e.repeat && !e.isComposing && e.keyCode !== IME_KEY_CODE && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;

/** Layers the browser itself closes on Esc, wherever the focus is: a native dialog and a light-dismiss popover (tooltips and toasts are manual ones). */
const POPOVER_OPEN = "[popover=auto]:popover-open";
export function nativeLayerOpen(doc: Pick<Document, "querySelector"> = document): boolean {
  if (doc.querySelector("dialog[open]")) return true;
  return typeof CSS !== "undefined" && CSS.supports?.("selector(:popover-open)") === true && !!doc.querySelector(POPOVER_OPEN);
}

/** For a panel, drawer, viewer or toolbar that closes on Esc from a page-wide listener: true when this Esc is its own, and marks it used. */
export function takeEscape(e: EscKey, covered: boolean = nativeLayerOpen()): boolean {
  if (covered || !freshEscape(e)) return false;
  e.preventDefault();
  return true;
}

const TEXT_FIELD = "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=range],[type=file]),textarea,[contenteditable]:not([contenteditable=false])";
const MESSAGE_BOX_ID = "workspace-composer";

/** Typing somewhere else than the message box: Esc there belongs to that field and never stops the work. */
const otherTextField = (t: unknown): boolean => {
  const el = t as { matches?: (selector: string) => boolean; id?: string } | null;
  return !!el?.matches?.(TEXT_FIELD) && el.id !== MESSAGE_BOX_ID;
};

/** When the last used Esc was pressed (event time, ms). */
let usedAt = -Infinity;

/**
 * Runs `act` on an Esc nothing on the page used. What is open is read before any handler runs (a menu may be gone from the page by the time
 * the key gets here), and the decision is made after every other handler, whenever that one was added. An Esc that never arrives was stopped
 * by whoever used it. `act` returns true when it closed something itself. One listener per page (the message box). Returns the cleanup.
 */
export function onFreeEscape(act: () => boolean | void,win: Pick<Window, "addEventListener" | "removeEventListener"> = window, covered: () => boolean = nativeLayerOpen): () => void {
  let last: ((e: KeyboardEvent) => void) | null = null;
  const drop = () => { if (last) win.removeEventListener("keydown", last); last = null; };
  const first = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    drop();
    const before = usedAt;
    const wasCovered = covered() || otherTextField(e.target);
    usedAt = e.timeStamp; // used, until the end of its way says otherwise
    last = (end) => {
      if (end !== e) return;
      drop();
      if (wasCovered || !freshEscape(e)) return;
      usedAt = before;
      if (e.timeStamp - before >= DOUBLE_ESC_MS && act() === true) usedAt = e.timeStamp;
    };
    win.addEventListener("keydown", last); // added now, so it runs after every listener already there
  };
  win.addEventListener("keydown", first, true);
  return () => { drop(); win.removeEventListener("keydown", first, true); };
}
