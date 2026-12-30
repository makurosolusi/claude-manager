// The voice keys: a tap starts dictation and the next one stops it; held, it lasts as long as the key. While a conversation runs the same
// key says "this is for the manager". Three more start or pause that conversation, end it, and switch voice replies. Every mounted mic
// offers itself here, and one listener for the whole page (speech.controls.tsx) decides which of them a press is for.
import { onScreen } from "@/components/keep.tsx";
import { conversationKey, forMe, isRunning, stopConversation, targetOf } from "./conversation.app.ts";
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
  /** Any other press is over: a short one, or one that Esc ended. */
  tapped?: () => void;
  /** It records, or waits for the microphone. */
  running: () => boolean;
}

/** Tap or hold, from downs and ups alone. */
export function createHold(now: () => number = () => Date.now()) {
  let on: { at: number; end: (() => void) | null; tapped?: () => void } | null = null;
  return {
    /** A second down without an up is the same press. */
    down(d: Dictate): void {
      if (on) return;
      const at = now(); // before the mic opens, which takes a moment
      on = { at, end: d.press() ? d.release : null, tapped: d.tapped };
    },
    /** `lost`: the key can no longer be followed (another window, a hidden page), so nothing may go on by itself. True when letting go
     *  ended what the press began. */
    up(lost = false): boolean {
      const was = on;
      on = null;
      if (was?.end && (lost || now() - was.at >= HOLD_MS)) { was.end(); return true; }
      was?.tapped?.();
      return false;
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
  /** It records, waits for the microphone or writes down: no conversation starts meanwhile. */
  busy?: () => boolean;
  /** What the mic last told the user. */
  said?: () => string | null;
  /** Switches the chat's voice replies, as a click on their button does: now on, now off, or null when voice is not set up and the
   *  settings were opened. Nothing where there is no such button. */
  replies?: () => boolean | null | void;
  /** A mic beside a text of its own (a note), not a message box: only for a press while the focus is in `root`. */
  own?: boolean;
}

const offers = new Set<VoiceOffer>(); // in the order they came onto the page
const hold = createHold();

/** The press that is still open is over and ends nothing: its up will not come, or what it began has ended. */
export function dropVoicePress(): void { hold.forget(); hold.up(); }

/** A mounted mic takes part; returns its removal. */
export function offerVoice(offer: VoiceOffer): () => void {
  offers.add(offer);
  return () => { offers.delete(offer); hold.forget(offer.dictate); };
}

const openModal = (): Element | undefined => [...document.querySelectorAll('dialog:modal, [aria-modal="true"]')].findLast(onScreen);

/** The mic a press is for: one that runs (a press ends it, wherever the focus is), else the one with the focus, else the newest message
 *  box. An open dialog leaves only what is inside it. */
export function voiceTaker(): VoiceOffer | null {
  const all = [...offers];
  const running = all.findLast((o) => o.dictate.running());
  if (running) return running;
  const modal = openModal();
  const reach = modal ? all.filter((o) => modal.contains(o.root())) : all;
  const focus = document.activeElement;
  return reach.findLast((o) => !!focus && !!o.root()?.contains(focus)) ?? reach.findLast((o) => !o.own) ?? null;
}

/** A mic on the page records, waits for the microphone or writes down. */
export const anyMicBusy = (): boolean => [...offers].some((o) => o.busy?.());

/** The dictate key while a conversation runs. */
const FOR_ME: Dictate = {
  press: () => { forMe(true); return true; },
  release: () => forMe(false, true),
  tapped: () => forMe(false),
  running: () => false,
};

const ACTIONS = ["dictate", "conversation", "endConversation", "replies"] as const;

/** Whether what is on screen can't have a talk: an open dialog, or a chat that takes no messages. A talk would start unseen, or with
 *  another chat's manager. */
function noTalkHere(taker: VoiceOffer | null): boolean {
  if (taker?.managerId) return false;
  if (openModal()) return true;
  const box = taker && !taker.own ? taker : [...offers].findLast((o) => !o.own);
  return !!box && !box.managerId;
}

/** The replies key. `taken`: something here takes it; `now`: what the switch answered, undefined when nothing was switched. */
export function pressVoiceReplies(): { taken: boolean; now: boolean | null | void } {
  const talks = isRunning();
  const taker = voiceTaker();
  const now = !talks && !taker?.busy?.() ? taker?.replies?.() : undefined; // in a conversation every answer is spoken; while dictating the button is off
  return { taken: talks || !!taker, now };
}

/** The key of `action` went down or up, wherever it was pressed; only the dictate key has an up. Down: false when nothing is there to
 *  take it. Up: true when letting go ended what the press began. */
export function voicePress(action: (typeof ACTIONS)[number], down: boolean, lost = false): boolean {
  if (!down) return action === "dictate" && hold.up(lost);
  if (action === "replies") return pressVoiceReplies().taken;
  const talks = isRunning();
  if (action === "endConversation") {
    if (talks) stopConversation();
    return true; // never typed, also with no talk to end
  }
  const taker = voiceTaker();
  if (action === "dictate") {
    const to = talks ? FOR_ME : taker?.dictate;
    if (to) hold.down(to);
    return !!to;
  }
  if (!talks && (anyMicBusy() || noTalkHere(taker))) return true; // one recording at a time
  const managerId = taker?.managerId ?? targetOf();
  conversationKey(managerId);
  return talks || managerId !== null;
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
    const action = ACTIONS.find((a) => hears(a, e));
    if (!action || inOwnKeys(e.target)) return;
    if (e.repeat) { if (action === "endConversation" || isRunning() || voiceTaker()) e.preventDefault(); return; } // still down since before the page lost it
    // A Mac tells no up of a letter while Cmd is down. The end key lets go of nothing: a turn he holds is not sent, as with a click on End.
    if (action !== "endConversation") letGo(false);
    if (!voicePress(action, true)) return;
    e.preventDefault();
    if (held) return; // the end key beside a dictate key that is still down: its up is the one to come
    taken = keyOf(e);
    if (action === "dictate") held = MODIFIERS.filter((m) => e[m]);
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
