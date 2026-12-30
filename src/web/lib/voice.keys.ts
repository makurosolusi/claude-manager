// The voice keys: a tap starts dictation and the next one stops it; held, it lasts as long as the key. Every mounted mic offers itself
// here, and one listener for the whole page (speech.controls.tsx) decides which of them a press is for.
import { onScreen } from "@/components/keep.tsx";
import { inOwnKeys } from "./notes.float.ts";
import { hears } from "./shortcuts.keys.ts";

/** Held this long or longer, letting go ends what the press began; shorter, it was a tap and goes on. */
export const HOLD_MS = 400;

/** What a press does to a mic. */
export interface Dictate {
  /** The key went down: starts, or stops what runs. True when this press began it, so a long hold ends it by letting go. */
  press: () => boolean;
  /** A long press that began it was let go. */
  release: () => void;
  /** It records, or waits for the microphone. */
  running: () => boolean;
}

/** Tap or hold, from downs and ups alone. */
export function createHold(now: () => number = () => Date.now()) {
  let on: { at: number; end: (() => void) | null } | null = null;
  return {
    /** A second down without an up is the same press. */
    down(d: Dictate): void {
      if (on) return;
      const at = now(); // before the mic opens, which takes a moment
      on = { at, end: d.press() ? d.release : null };
    },
    /** `lost`: the key can no longer be followed (another window, a hidden page), so nothing may go on by itself. */
    up(lost = false): void {
      const was = on;
      on = null;
      if (was?.end && (lost || now() - was.at >= HOLD_MS)) was.end();
    },
    /** The up that is still to come ends nothing: Esc dropped it, or its mic left the page (`d`). */
    forget(d?: Dictate): void { if (on && (!d || on.end === d.release)) on.end = null; },
  };
}

export interface VoiceOffer {
  /** The part of the page that counts as the mic's own; null while it is not known. */
  root: () => Element | null;
  /** The chat it writes in. */
  managerId?: string;
  dictate: Dictate;
  /** Switches the chat's voice replies. */
  replies?: () => void;
  /** A mic beside a text of its own (a note), not a message box: only for a press while the focus is in `root`. */
  own?: boolean;
}

const offers = new Set<VoiceOffer>(); // in the order they came onto the page
const hold = createHold();

/** A mounted mic takes part; returns its removal. */
export function offerVoice(offer: VoiceOffer): () => void {
  offers.add(offer);
  return () => { offers.delete(offer); hold.forget(offer.dictate); };
}

/** The mic a press is for: one that runs (a press ends it, wherever the focus is), else the one with the focus, else the newest message
 *  box. An open dialog leaves only what is inside it. */
export function voiceTaker(): VoiceOffer | null {
  const all = [...offers];
  const running = all.findLast((o) => o.dictate.running());
  if (running) return running;
  const modal = [...document.querySelectorAll('dialog:modal, [aria-modal="true"]')].findLast(onScreen);
  const reach = modal ? all.filter((o) => modal.contains(o.root())) : all;
  const focus = document.activeElement;
  return reach.findLast((o) => !!focus && !!o.root()?.contains(focus)) ?? reach.findLast((o) => !o.own) ?? null;
}

/** The key of `action` went down or up, wherever it was pressed. False when no mic is there to take it. */
export function voicePress(_action: "dictate", down: boolean, lost = false): boolean {
  if (!down) { hold.up(lost); return true; }
  const taker = voiceTaker();
  if (taker) hold.down(taker.dictate);
  return !!taker;
}

const MODIFIERS = ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const;
type Modifiers = Pick<KeyboardEvent, (typeof MODIFIERS)[number]>;
const keyOf = (e: KeyboardEvent): string => e.code || e.key.toLowerCase();

/** Listens for the voice keys on the whole page; returns the stop. Mounted once. */
export function listenVoice(): () => void {
  let taken: string | null = null; // the key we took, until it is up: its repeats type nothing, also once Alt is no longer down
  let held: (typeof MODIFIERS)[number][] | null = null; // the modifiers that keep the press going
  const letGo = (lost: boolean) => { if (!held) return; held = null; voicePress("dictate", false, lost); };
  /** The end of the press may never have reached this page: then the next event without its modifier tells. */
  const check = (e: Modifiers) => { if (held?.some((m) => !e[m])) letGo(false); };

  const onDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") hold.forget(); // the mic drops the clip itself
    check(e);
    if (e.repeat && keyOf(e) === taken) { e.preventDefault(); return; }
    if (!hears("dictate", e) || inOwnKeys(e.target)) return;
    if (e.repeat) { if (voiceTaker()) e.preventDefault(); return; } // still down since before the page lost it
    letGo(false); // a Mac tells no up of a letter while Cmd is down
    if (!voicePress("dictate", true)) return;
    e.preventDefault();
    taken = keyOf(e);
    held = MODIFIERS.filter((m) => e[m]);
  };
  const onUp = (e: KeyboardEvent) => {
    if (keyOf(e) === taken) { taken = null; letGo(false); } else check(e);
  };
  const onLost = () => { taken = null; letGo(true); };
  const onHidden = () => { if (document.visibilityState === "hidden") onLost(); };

  window.addEventListener("keydown", onDown, true);
  window.addEventListener("keyup", onUp, true);
  window.addEventListener("pointerdown", check, true);
  window.addEventListener("pointermove", check, true);
  window.addEventListener("blur", onLost); // not in the capture phase, where the blur of every field passes too
  window.addEventListener("pagehide", onLost);
  document.addEventListener("visibilitychange", onHidden);
  return () => {
    window.removeEventListener("keydown", onDown, true);
    window.removeEventListener("keyup", onUp, true);
    window.removeEventListener("pointerdown", check, true);
    window.removeEventListener("pointermove", check, true);
    window.removeEventListener("blur", onLost);
    window.removeEventListener("pagehide", onLost);
    document.removeEventListener("visibilitychange", onHidden);
    onLost();
  };
}
