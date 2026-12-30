import { isConversationOn, isPlainMicBusy } from "./conversation.lock.ts";
import { isFinal, keep, offerOf, readKept, wentBackByItself, type PageUpdate, type UpdateStore } from "./update.client.ts";

// When the big update dialog shows (docs/plans/update-dialog-rollback-t2416.md, "The dialog"); update.dialog.tsx only draws it.

export type DialogState = "none" | "offer" | "running" | "failed";
export interface Later { version: string; at: number }

export const LATER_KEY = "cm.update.later";
/** A reload this soon after "Later" is the same opening. */
export const SAME_OPENING_MS = 30 * 60_000;
/** A tab out of sight this long is opened anew when it comes back. */
export const AWAY_MS = 6 * 60 * 60_000;
/** After the owner was busy: how long nothing may happen before the dialog shows. */
export const QUIET_MS = 10_000;
/** A focused field, terminal or editor counts as in use only this long after his last key or pointer press; pages focus their chat box by themselves. */
export const FOCUS_USE_MS = 60_000;
/** Right after the dialog opens, a press already on its way must not answer it. */
export const OPEN_GUARD_MS = 700;
export const justOpened = (openedAt: number, now: number): boolean => now - openedAt < OPEN_GUARD_MS;

/** "Later" still counts for `version`; one dated in the future (a clock set back) does not. */
export const laterHolds = (later: Later | null, version: string | null | undefined, now: number): boolean =>
  !!later && later.version === version && now >= later.at && now - later.at < SAME_OPENING_MS;

/** `view` is undefined on a page that cannot act (a paired phone, read-only) and before the check answers. */
export function updateDialogState(view: PageUpdate | undefined, store: UpdateStore, later: Later | null, busy: boolean, now: number): DialogState {
  if (!view || view.install?.ok === false) return "none";
  const { run } = store;
  // A run found under way belongs to the chip; only the one started here keeps the dialog.
  if (run && !isFinal(run)) return store.own && store.watching ? "running" : "none";
  if (busy) return "none";
  // One that ended before anything changed (no network) is told only to the page that asked for it; an automatic one tries again.
  if (run && (run.phase === "rolled-back" || (run.phase === "failed" && store.own)) && run.from === view.current) return "failed";
  // The version that kept stopping was left by itself: told once, although the going back itself worked.
  if (run && wentBackByItself(run) && run.to === view.current) return "failed";
  if (run?.phase === "done-by-hand" && store.own) return "failed";
  if (!offerOf(view) || !view.latest) return "none";
  if (laterHolds(later, view.latest, now)) return "none";
  return "offer";
}

/** This computer or the owner's own tunnel, with write access; a paired phone and a read-only page can do nothing. */
export const mayUpdateHere = (place: { local: boolean | null; tunnel: boolean }, write: boolean | null): boolean =>
  write === true && (place.local === true || place.tunnel);

export function readLater(): Later | null {
  const text = readKept(LATER_KEY);
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<Later> | null;
    return typeof v?.version === "string" && typeof v.at === "number" ? { version: v.version, at: v.at } : null;
  } catch (err) {
    console.warn(`update: ${LATER_KEY} is not readable: ${(err as Error).message}`);
    return null;
  }
}
export const writeLater = (version: string, at: number): void => keep(LATER_KEY, JSON.stringify({ version, at }));

const FIELD = "textarea, select, input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), [contenteditable]:not([contenteditable=false]), .xterm, .cm-editor, iframe";
const MESSAGE_BOX = "textarea:not([readonly]):not(:disabled):not(.xterm textarea)"; // a terminal's hidden textarea is no message box
const LAYER = "dialog[open], [aria-modal=true], [data-full-picture]";
/** Marks the update dialog itself, which is not "another dialog". */
export const OWN_DIALOG = "data-update-dialog";

const visible = (el: Element): boolean => el.getClientRects().length > 0;

/** Whether the owner is in the middle of something: typing, a field he uses, talking, recording, a question he began to answer, or another dialog or viewer. `pressedAt`: his last real press, null = none since the page opened. */
export function ownerBusy(doc: Pick<Document, "activeElement" | "querySelectorAll">, recording: boolean, pressedAt: number | null, now: number): boolean {
  if (recording || isConversationOn() || isPlainMicBusy()) return true;
  const using = pressedAt !== null && now - pressedAt < FOCUS_USE_MS;
  if (using && doc.activeElement?.closest(FIELD) && !doc.activeElement.closest(`[${OWN_DIALOG}]`)) return true;
  if ([...doc.querySelectorAll<HTMLTextAreaElement>(MESSAGE_BOX)].some((box) => box.value.trim() !== "" && visible(box))) return true;
  // No time limit: a half-given answer waits for him however long he thinks.
  if ([...doc.querySelectorAll("[data-half-answered]")].some(visible)) return true;
  return [...doc.querySelectorAll(LAYER)].some((el) => !el.hasAttribute(OWN_DIALOG) && visible(el));
}
