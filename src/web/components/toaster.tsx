import { useEffect, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Z } from "@/lib/layers.ts";

/** Id of the one toast region; every Toast on any page lands in it, so toasts stack instead of covering each other. */
export const TOASTER_ID = "cm-toaster";
// At most 3 toasts show (`nth-last-child(n+4)` hides older ones until a newer one closes); a static class, so Tailwind can see it.
// The region is a manual popover in the browser's top layer, so a toast shows above a modal <dialog> (a drawer, a confirm); the
// popover defaults (centered, bordered, full inset) are reset here.
// It sits top-right under the 3rem app header (top-14), never at the bottom: the chat composer's Send button, page footers and
// bottom bars are there, and a toast covered them.
export const TOASTER_REGION = `pointer-events-none fixed inset-x-4 top-14 bottom-auto m-0 h-auto max-h-none w-auto max-w-none overflow-visible border-0 bg-transparent p-0 ${Z.toast} flex flex-col items-stretch gap-2 sm:left-auto sm:items-end [&>*:nth-last-child(n+4)]:hidden`;

/** The shared region at the end of `<body>`, created on first use (no provider to mount). */
function region(): HTMLElement {
  const found = document.getElementById(TOASTER_ID);
  if (found) return found;
  const el = document.createElement("section");
  el.id = TOASTER_ID;
  el.setAttribute("aria-label", "Notifications");
  el.setAttribute("aria-live", "polite");
  el.className = TOASTER_REGION;
  el.setAttribute("popover", "manual");
  document.body.append(el);
  return el;
}

/**
 * Puts the region on top of the top layer: a dialog opened after it would cover it, so each new toast shows it again (hide, then
 * show, moves it last in the top layer). A browser without popovers keeps it a plain fixed region.
 */
export function raiseRegion(el: HTMLElement): void {
  if (typeof el.showPopover !== "function") return;
  if (el.matches(":popover-open")) el.hidePopover();
  el.showPopover();
}

/** Raises the region when a toast mounts (a child, so Toast itself stays hook-free). */
function RaiseOnMount() {
  useLayoutEffect(() => { raiseRegion(region()); }, []);
  return null;
}

/** How long a toast with an action (Undo) stays when `autoDismissMs` is not set: long enough to read it and reach the button. */
export const ACTION_TOAST_MS = 8000;

/** CSS variable on the region: px between the composer's top edge and the bottom of the viewport (see useToastLift). */
export const TOAST_LIFT_VAR = "--toast-lift";

/** Space under the composer's top edge that a bottom-anchored toast must clear; never negative. */
export const liftFor = (composerTop: number, viewportHeight: number) => Math.max(0, Math.round(viewportHeight - composerTop));

/** Sets (px) or clears (null) the lift on a region. */
export function setToastLift(el: Pick<HTMLElement, "style">, px: number | null): void {
  if (px === null) el.style.removeProperty(TOAST_LIFT_VAR);
  else el.style.setProperty(TOAST_LIFT_VAR, `${px}px`);
}

/**
 * For a composer: keeps `--toast-lift` on the toast region equal to the composer's height (it grows with the text and the keyboard),
 * so any toast placed at the bottom can clear it. The region sits top-right today, so nothing moves; the variable is the contract.
 */
export function useToastLift(target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const at = region();
    const apply = () => setToastLift(at, liftFor(el.getBoundingClientRect().top, window.innerHeight));
    apply();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    watch?.observe(el);
    window.addEventListener("resize", apply);
    return () => { watch?.disconnect(); window.removeEventListener("resize", apply); setToastLift(at, null); };
  }, [target]);
}

/** A button in a toast (Undo). Runs `onClick`, then closes the toast. */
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
  /** 28rem instead of 24rem from `sm` (longer text, e.g. with an Undo). */
  wide?: boolean;
}

/** A floating notice in the shared top-right stack (under the app header) (full width on phones); success and info are polite, danger is an alert. Render it while it should show. */
export function Toast({ tone, onClose, autoDismissMs, action, children, wide }: ToastProps) {
  const item = (
    <div className={`pointer-events-auto w-full rounded-md shadow-lg ${wide ? "sm:w-[28rem]" : "sm:w-96"} [&>div]:bg-card motion-safe:transition motion-safe:duration-200 motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0`}>
      <RaiseOnMount />
      <NoticeBar tone={tone} onClose={onClose} autoDismissMs={autoDismissMs ?? (action ? ACTION_TOAST_MS : undefined)}>
        {children}
        {action && (
          <button type="button" onClick={() => { action.onClick(); onClose(); }} className="mt-1 block min-h-6 rounded-sm font-medium underline underline-offset-2 focus-ring max-sm:min-h-11">{action.label}</button>
        )}
      </NoticeBar>
    </div>
  );
  // No DOM when rendered to a string (tests): show it in place.
  return typeof document === "undefined" ? item : createPortal(item, region());
}
