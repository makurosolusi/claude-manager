import { ZoomIn } from "lucide-react";
import { enlargeLabel } from "@/components/chat.lightbox.tsx";
import { cn } from "@/lib/cn.ts";

/** A preview picture that opens in the viewer: a zoom-in cursor, and a magnifier on hover or focus (always on touch). */
export function PictureButton({ name, onOpen, className, children, pinned }: { name: string; onOpen: () => void; className: string; children: React.ReactNode; /** The magnifier always shows, at the top right. */ pinned?: boolean }) {
  return (
    // Focused by hand: the viewer gives focus back to it, and not every browser focuses a clicked button.
    <button type="button" aria-label={enlargeLabel(name)} onClick={(e) => { e.currentTarget.focus(); onOpen(); }}
      className={cn("group relative flex cursor-zoom-in items-center justify-center overflow-hidden outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring", className)}>
      {children}
      <span aria-hidden className={cn("pointer-events-none absolute right-2 inline-flex size-7 items-center justify-center rounded-md border bg-background/90 text-foreground", pinned ? "top-2" : "bottom-2 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 motion-safe:transition-opacity [@media(hover:none)]:opacity-100 pointer-coarse:opacity-100")}><ZoomIn className="size-4" /></span>
    </button>
  );
}
