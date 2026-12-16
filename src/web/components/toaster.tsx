import { useLayoutEffect, type ReactNode, type RefObject } from "react";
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

/** Room kept between a bottom bar's top edge and the lowest toast, in px. */
const LIFT_GAP_PX = 8;
/** Bottom bars on screen now, by key → how far above the viewport bottom their top edge is (px). */
const lifts = new Map<object, number>();

/** The highest registered bottom bar plus a gap; 0 with none. The stack is at the top now, so nothing moves it by this (kept for the bars that register). */
export const toastLift = (): number => (lifts.size ? Math.max(...lifts.values()) + LIFT_GAP_PX : 0);

/** Registers (px) or removes (null) a fixed bottom bar. Prefer `useToastLift`. */
export function setToastLift(key: object, px: number | null): void {
  if (px === null) lifts.delete(key);
  else lifts.set(key, px);
}

/** A fixed bottom bar calls this while it shows, so toasts float above it instead of covering it; it measures the bar itself. */
export function useToastLift(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const key = {};
    const measure = () => setToastLift(key, Math.max(0, window.innerHeight - el.getBoundingClientRect().top));
    measure();
    addEventListener("resize", measure);
    return () => { removeEventListener("resize", measure); setToastLift(key, null); };
  }, [ref, active]);
}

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

/** Props of one toast. */
export interface ToastProps {
  tone: "success" | "danger" | "warning" | "info";
  /** The X and the auto-dismiss timer call this; keep it stable (useCallback) or the timer restarts each render. */
  onClose: () => void;
  /** Override the tone default (success 8 s, others stay); 0 = stays until closed. */
  autoDismissMs?: number;
  /** Title line first, then at most a line and a link. */
  children: ReactNode;
  /** 28rem instead of 24rem from `sm` (longer text, e.g. with an Undo). */
  wide?: boolean;
}

/** A floating notice in the shared top-right stack (under the app header) (full width on phones); success and info are polite, danger is an alert. Render it while it should show. */
export function Toast({ tone, onClose, autoDismissMs, children, wide }: ToastProps) {
  const item = (
    <div className={`pointer-events-auto w-full rounded-md shadow-lg ${wide ? "sm:w-[28rem]" : "sm:w-96"} [&>div]:bg-card motion-safe:transition motion-safe:duration-200 motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0`}>
      <RaiseOnMount />
      <NoticeBar tone={tone} onClose={onClose} autoDismissMs={autoDismissMs}>{children}</NoticeBar>
    </div>
  );
  // No DOM when rendered to a string (tests): show it in place.
  return typeof document === "undefined" ? item : createPortal(item, region());
}
