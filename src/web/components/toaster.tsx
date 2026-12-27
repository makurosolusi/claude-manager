import { useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Z } from "@/lib/layers.ts";

/** Id of the one toast region; every Toast on any page lands in it, so toasts stack instead of covering each other. */
export const TOASTER_ID = "cm-toaster";
// At most 3 toasts show (`nth-last-child(n+4)` hides older ones until a newer one closes); a static class, so Tailwind can see it.
// The region is a manual popover in the browser's top layer, so a toast shows above a modal <dialog> (a drawer, a confirm); the
// popover defaults (centered, bordered, full inset) are reset here.
// It is the only place for a small notice, so the owner knows where to look: the bottom right corner, on phones along the bottom edge.
// Never at the top, where it covered page titles and header buttons. It sits above the page footer (bottom-16) and a phone's floating
// button (bottom-20), plus the status bar's height, and `clearComposer` lifts it over a message box it would cover.
export const TOASTER_REGION = `pointer-events-none fixed inset-x-4 top-auto bottom-[calc(5rem+var(--status-bar))] m-0 h-auto max-h-none w-auto max-w-none overflow-visible border-0 bg-transparent p-0 ${Z.toast} flex flex-col items-stretch gap-2 sm:right-4 sm:bottom-[calc(4rem+var(--status-bar))] sm:left-auto sm:items-end [&>*:nth-last-child(n+4)]:hidden`;
const COMPOSER_GAP_PX = 8;

/** Moves the region above any message box (with what sits on it) that its default corner would cover. */
export function clearComposer(el: HTMLElement, boxes: Iterable<Element>, viewport: number): void {
  el.style.bottom = "";
  const toasts = el.getBoundingClientRect();
  const tops = [...boxes].map((box) => box.getBoundingClientRect())
    .filter((r) => r.left < toasts.right && r.right > toasts.left && r.top < toasts.bottom && r.bottom > toasts.top)
    .map((r) => r.top);
  if (tops.length) el.style.bottom = `${viewport - Math.min(...tops) + COMPOSER_GAP_PX}px`;
}

/** Keeps the region clear of the message box while a toast shows; returns the cleanup. */
function watchComposer(el: HTMLElement): (() => void) | undefined {
  // The tests' tiny page has no layout to measure.
  if (typeof el.getBoundingClientRect !== "function" || typeof document.querySelectorAll !== "function") return;
  const boxes = () => document.querySelectorAll("[data-composer-stack]");
  const place = () => clearComposer(el, boxes(), window.innerHeight);
  const later = () => requestAnimationFrame(place);
  place();
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
  for (const box of boxes()) sizes?.observe(box);
  const events = ["resize", "hashchange", "focusin"] as const;
  for (const type of events) window.addEventListener(type, later);
  return () => { sizes?.disconnect(); for (const type of events) window.removeEventListener(type, later); };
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
  useLayoutEffect(() => {
    const el = region();
    raiseRegion(el);
    return watchComposer(el);
  }, []);
  return null;
}

/** How long a toast with an action (Undo) stays when `autoDismissMs` is not set: long enough to read it and reach the button. */
export const ACTION_TOAST_MS = 8000;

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

/** Classes of the toast's own box. */
const toastBoxClass = (wide: boolean | undefined): string =>
  `pointer-events-auto w-full rounded-md shadow-lg ${wide ? "sm:w-[28rem]" : "sm:w-96"} [&>div]:bg-card motion-safe:transition motion-safe:duration-200 motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0`;

/** A floating notice in the shared stack at the bottom right (full width on phones); success and info are polite, danger is an alert. Render it while it should show. */
export function Toast({ tone, onClose, autoDismissMs, action, children, wide }: ToastProps) {
  const item = (
    <div className={toastBoxClass(wide)}>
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
