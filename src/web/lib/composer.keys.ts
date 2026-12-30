// The keys of the message box: go to it, flip Ask / Do it, attach a file. Every mounted box offers itself here; one listener for the whole
// page, there as long as any box is, decides which of them a press is for, so a press acts once.
import { onScreen } from "@/components/keep.tsx";
import { inOwnKeys } from "./notes.float.ts";
import { hears } from "./shortcuts.keys.ts";

const BOX_ACTIONS = ["box", "question", "attach"] as const;
export type BoxAction = (typeof BOX_ACTIONS)[number];

export interface BoxOffer {
  /** The part of the page that is the box's own; null while it is not there. */
  root: () => Element | null;
  /** What `id` does in this box now; undefined when it cannot (read-only, sending is off, no switch). */
  act: (id: BoxAction) => (() => void) | undefined;
}

const offers = new Set<BoxOffer>(); // in the order they came onto the page
let taken: string | null = null; // the key we took, until it is up: its repeats type nothing, also once Alt is no longer down

const shown = (el: Element | null): el is Element => !!el && onScreen(el) && (el.checkVisibility?.() ?? true);

/** The box a press is for: the one with the focus, else the newest visible one. An open dialog leaves only what is inside it. */
function taker(): BoxOffer | undefined {
  const modal = [...document.querySelectorAll('dialog:modal, [aria-modal="true"]')].findLast(onScreen);
  const reach = [...offers].filter((o) => { const root = o.root(); return shown(root) && (!modal || modal.contains(root)); });
  const focus = document.activeElement;
  return reach.find((o) => !!focus && o.root()!.contains(focus)) ?? reach.at(-1);
}

const keyOf = (e: KeyboardEvent): string => e.code || e.key.toLowerCase();

function onDown(e: KeyboardEvent): void {
  if (e.repeat && keyOf(e) === taken) { e.preventDefault(); return; }
  const id = BOX_ACTIONS.find((a) => hears(a, e));
  if (!id || inOwnKeys(e.target)) return;
  const run = taker()?.act(id);
  if (!run) return;
  e.preventDefault();
  if (e.repeat) return; // still down since before the box was there
  taken = keyOf(e);
  run();
}
function onUp(e: KeyboardEvent): void { if (keyOf(e) === taken) taken = null; }

/** A mounted box takes part; returns its removal. */
export function offerBox(offer: BoxOffer): () => void {
  if (!offers.size) {
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
  }
  offers.add(offer);
  return () => {
    offers.delete(offer);
    if (offers.size) return;
    window.removeEventListener("keydown", onDown, true);
    window.removeEventListener("keyup", onUp, true);
    taken = null;
  };
}
