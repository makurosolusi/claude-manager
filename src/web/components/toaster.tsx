import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { NoticeBar } from "@/components/notice.bar.tsx";

/** Id of the one toast region; every Toast on any page lands in it, so toasts stack instead of covering each other. */
export const TOASTER_ID = "cm-toaster";
// At most 3 toasts show (`nth-last-child(n+4)` hides older ones until a newer one closes); a static class, so Tailwind can see it.
const REGION = "pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-stretch gap-2 sm:left-auto sm:items-end [&>*:nth-last-child(n+4)]:hidden";

/** The shared region at the end of `<body>`, created on first use (no provider to mount). */
function region(): HTMLElement {
  const found = document.getElementById(TOASTER_ID);
  if (found) return found;
  const el = document.createElement("section");
  el.id = TOASTER_ID;
  el.setAttribute("aria-label", "Notifications");
  el.setAttribute("aria-live", "polite");
  el.className = REGION;
  document.body.append(el);
  return el;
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

/** A floating notice in the shared bottom-right stack (full width on phones); success and info are polite, danger is an alert. Render it while it should show. */
export function Toast({ tone, onClose, autoDismissMs, children, wide }: ToastProps) {
  const item = (
    <div className={`pointer-events-auto w-full rounded-md shadow-lg ${wide ? "sm:w-[28rem]" : "sm:w-96"} [&>div]:bg-card motion-safe:transition motion-safe:duration-200 motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0`}>
      <NoticeBar tone={tone} onClose={onClose} autoDismissMs={autoDismissMs}>{children}</NoticeBar>
    </div>
  );
  // No DOM when rendered to a string (tests): show it in place.
  return typeof document === "undefined" ? item : createPortal(item, region());
}
