import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Maximize2, X } from "lucide-react";
import { BrowserCanvas } from "@/components/browser.canvas.lazy.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { FULL_PICTURE } from "@/lib/layers.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { words } from "../../lang/lang.ts";

// A browser's small picture, shown large over the page on one click (tap, Enter or Space). Watch only:
// no input reaches the page. The small picture's owner keeps the one subscription and raises its rate while `open`.

const SAY = words(
  { enlarge: (site: string) => `Enlarge ${site}`, hint: "Click to enlarge", page: "the page", close: "Close", watch: "Watch" },
  { enlarge: (site) => `Perbesar ${site}`, hint: "Klik untuk memperbesar", page: "halaman", close: "Tutup", watch: "Tonton" },
);

/** Whether the large view is open, and the picture's button that focus goes back to. */
export function useZoom() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, opener, show, close };
}
export type Zoom = ReturnType<typeof useZoom>;

/** A later click of a double-click: it belongs to the gesture the first one already answered. */
const repeated = (e: { detail: number }) => e.detail > 1;

/** The picture as a button: one click, tap, Enter or Space opens it. */
export function ZoomTrigger({ zoom, site, children }: { zoom: Zoom; site: string; children: ReactNode }) {
  const t = SAY();
  return (
    <button ref={zoom.opener} type="button" aria-label={t.enlarge(site || t.page)} title={t.hint}
      // A double-click that closed the large view ends here: it must not open it again.
      onClick={(e) => { if (!repeated(e)) zoom.show(); }}
      className="group/zoom relative block size-full cursor-zoom-in select-none outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">
      {children}
      <span aria-hidden className="absolute right-1 bottom-1 rounded bg-black/60 p-1 text-white opacity-0 group-hover/zoom:opacity-100 group-focus-visible/zoom:opacity-100 pointer-coarse:opacity-100">
        <Maximize2 className="size-3.5" />
      </span>
    </button>
  );
}

export interface BrowserZoomProps {
  feed: BrowserFeed | null;
  id: string;
  connected: boolean;
  title: string;
  /** The page's place in plain words; empty for a blank page. */
  place: string;
  label: string;
  placeholder: string;
  /** The full page of one of our own browsers, where he can take over. */
  watch?: string;
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** The large live picture over the whole window; a click on the picture, Esc or × closes it. */
export function BrowserZoom({ feed, id, connected, title, place, label, placeholder, watch, opener, onClose }: BrowserZoomProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const t = SAY();
  useEffect(() => {
    const d = dialog.current;
    const back = opener.current;
    const root = document.documentElement;
    const scroll = root.style.overflow;
    root.style.overflow = "hidden";
    d?.showModal();
    close.current?.focus();
    return () => {
      root.style.overflow = scroll;
      d?.close();
      back?.focus({ preventScroll: true });
    };
  }, [opener]);
  return (
    <dialog ref={dialog} {...FULL_PICTURE} aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none select-none flex-col gap-2 overflow-hidden overscroll-contain border-0 bg-background p-3 text-foreground open:flex">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{title}</p>
          {place && <p className="truncate text-xs text-muted-foreground">{place}</p>}
        </div>
        {watch && <a href={watch} onClick={onClose} className={cn(buttonVariants({ size: "sm" }), "focus-ring pointer-coarse:min-h-11")}>{t.watch}</a>}
        <Button ref={close} size="icon-sm" variant="ghost" aria-label={t.close} title={t.close} onClick={onClose} className="max-sm:size-11 pointer-coarse:size-11"><X aria-hidden /></Button>
      </div>
      {/* The second click of the double-click (or double-tap) that opened the view lands here and must not shut it. */}
      <div data-zoom-picture className="min-h-0 flex-1 cursor-zoom-out" onClick={(e) => { if (!repeated(e)) onClose(); }}>
        <BrowserCanvas feed={feed} id={id} connected={connected} input={false} variant="zoom" label={label} placeholder={placeholder} />
      </div>
    </dialog>
  );
}
