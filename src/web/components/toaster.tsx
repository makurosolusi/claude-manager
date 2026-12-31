import { useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Z } from "@/lib/layers.ts";

/** Id of the one floating region; every small notice on any page lands in it, so they stack instead of covering each other. */
export const TOASTER_ID = "cm-toaster";
// One fixed place: the top right corner under the header (below 640 px: the full width). Nothing is typed or sent there and the
// message cards already live there, so it never moves for a page, a message box or the status bar.
// The region is a manual popover in the browser's top layer, so a notice shows above a modal <dialog>; the popover defaults
// (centered, bordered, full inset) are reset here. Its padding keeps the scroll from clipping shadows (they fall down and to the
// right: pb-6, and sm:pr-4 with sm:right-0); the boxes themselves stand 3.5rem from the top, 1rem from the right and 24rem wide
// (phones: 0.5rem from each side).
export const TOASTER_REGION = `pointer-events-none fixed top-[calc(3rem+env(safe-area-inset-top))] right-0 bottom-auto left-0 m-0 flex h-auto max-h-[65dvh] w-auto max-w-none flex-col gap-2 overflow-y-auto border-0 bg-transparent px-2 pt-2 pb-6 ${Z.toast} sm:right-0 sm:left-auto sm:max-h-[calc(100dvh-13rem)] sm:w-[25.5rem] sm:pr-4`;

/** The parts of the region, one list in this order: message cards, toasts and the drive plan card, the count of waiting messages. */
export type ToasterSlotName = "messages" | "toasts" | "more";
// At most three boxes: with a message card (PeerNotices shows up to two) one toast; without one three toasts, on a phone two.
// Newest on top (older ones wait until a newer one closes); the drive plan card is never hidden.
export const SLOT_CLASSES: Record<ToasterSlotName, string> = {
  messages: "flex shrink-0 flex-col gap-2 empty:hidden",
  toasts: "flex shrink-0 flex-col-reverse gap-2 empty:hidden [&>*:nth-last-child(n+4):not([role=alertdialog])]:hidden max-sm:[&>*:nth-last-child(n+3):not([role=alertdialog])]:hidden [[data-slot=messages]:not(:empty)+&>*:nth-last-child(n+2):not([role=alertdialog])]:hidden",
  more: "flex shrink-0 flex-col gap-2 empty:hidden",
};

/** The region once made: a dialog removed from the page takes it along, and it is put back. */
let kept: HTMLElement | undefined;

/** The shared region at the end of `<body>`, created on first use (no provider to mount). */
function region(): HTMLElement {
  const found = document.getElementById(TOASTER_ID);
  if (found) return found;
  if (kept && kept.ownerDocument === document) {
    document.body.append(kept);
    return kept;
  }
  const el = document.createElement("section");
  el.id = TOASTER_ID;
  el.setAttribute("aria-label", "Notifications");
  el.className = TOASTER_REGION;
  el.setAttribute("popover", "manual");
  for (const name of ["messages", "toasts", "more"] as const) {
    const slot = document.createElement("div");
    slot.className = SLOT_CLASSES[name];
    slot.setAttribute("data-slot", name);
    if (name === "messages") slot.setAttribute("aria-label", "Messages");
    else if (name === "toasts") slot.setAttribute("aria-live", "polite");
    el.appendChild(slot);
  }
  document.body.append(el);
  return (kept = el);
}

/** The focused element when it is inside `el`: moving or re-showing the region would drop its focus. */
function focusedIn(el: HTMLElement): HTMLElement | null {
  const active = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
  return active && el.contains?.(active) ? active : null;
}

/**
 * Puts the region on top of the top layer: a dialog opened after it would cover it, so each new notice shows it again (hide, then
 * show, moves it last in the top layer). A browser without popovers keeps it a plain fixed region.
 */
export function raiseRegion(el: HTMLElement): void {
  if (typeof el.showPopover !== "function") return;
  const active = focusedIn(el);
  if (el.matches(":popover-open")) el.hidePopover();
  el.showPopover();
  active?.focus();
}

/**
 * Keeps the region inside the topmost open modal dialog (the rest of the page takes no clicks then), else in `<body>`. It is moved,
 * not remounted, so a half-written reply survives. `again` raises it even when it did not move, unless he is typing in it.
 */
export function placeRegion(el: HTMLElement, again: boolean): void {
  const home = [...(document.querySelectorAll?.("dialog:modal") ?? [])].at(-1) ?? document.body;
  const active = focusedIn(el);
  // `undefined` only on the tests' tiny page, where there is nothing to move.
  if (el.parentElement !== undefined && el.parentElement !== home) home.append(el);
  else if (!again || active) return;
  raiseRegion(el);
  active?.focus();
}

/** Places the region while something is in it (a child, so Toast itself stays hook-free). `raise` changing puts it back on top. */
function StayOnTop({ raise }: { raise?: number }) {
  useLayoutEffect(() => {
    const el = region();
    placeRegion(el, true);
    if (typeof MutationObserver === "undefined") return;
    const watch = new MutationObserver((list) => placeRegion(el, list.some((r) => r.type === "attributes")));
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    return () => watch.disconnect();
  }, [raise]);
  return null;
}

/** Draws `children` in a part of the shared region; without a DOM (rendered to a string) in place. */
export function inToaster(slot: ToasterSlotName, children: ReactElement, raise?: number): ReactElement {
  if (typeof document === "undefined") return children;
  const el = region();
  return createPortal(<><StayOnTop raise={raise} />{children}</>, el.querySelector?.<HTMLElement>(`[data-slot="${slot}"]`) ?? el);
}

/** How long a toast with an action (Undo) stays when `autoDismissMs` is not set: long enough to read it and reach the button. */
export const ACTION_TOAST_MS = 8000;

/** A button in a toast (Undo). Closes the toast, then runs `onClick`, so a notice it shows stays. */
export interface ToastAction { label: string; onClick: () => void }

/** Props of one toast. */
export interface ToastProps {
  tone: "success" | "danger" | "warning" | "info";
  /** The X and the auto-dismiss timer call this; keep it stable (useCallback) or the timer restarts each render. */
  onClose: () => void;
  /** Override the default (success 8 s, a toast with an `action` ACTION_TOAST_MS, others stay); 0 = stays until closed. */
  autoDismissMs?: number;
  /** A button after the text, such as Undo. */
  action?: ToastAction;
  /** Title line first, then at most a line and a link. */
  children: ReactNode;
}

/** Classes of the toast's own box. */
const TOAST_BOX = "pointer-events-auto w-full min-w-0 motion-safe:transition motion-safe:duration-200 motion-safe:starting:-translate-y-3 motion-safe:starting:opacity-0";

/** A floating notice in the shared region at the top right; success and info are polite, danger is an alert. Render it while it should show. */
export function Toast({ tone, onClose, autoDismissMs, action, children }: ToastProps) {
  return inToaster("toasts", (
    <div className={TOAST_BOX}>
      <NoticeBar floating tone={tone} onClose={onClose} autoDismissMs={autoDismissMs ?? (action ? ACTION_TOAST_MS : undefined)}>
        {children}
        {action && (
          <Button type="button" size="xs" variant="outline" className="mt-2 flex w-fit" onClick={() => { onClose(); action.onClick(); }}>{action.label}</Button>
        )}
      </NoticeBar>
    </div>
  ));
}
