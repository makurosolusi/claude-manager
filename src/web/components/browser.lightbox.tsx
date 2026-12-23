import { useEffect } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { StepRow } from "../../server/browser.steps.ts";
import { thumbUrl, useThumbSrc } from "@/components/browser.history.timeline.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { FULL_PICTURE, Z } from "@/lib/layers.ts";

/** One still of a session, large, with its step; arrows or the buttons step through the stills, Esc closes. */
export function BrowserLightbox({ stills, at, onStep, onClose }: { stills: readonly StepRow[]; at: number; onStep: (to: number) => void; onClose: () => void }) {
  const row = stills[at];
  const src = useThumbSrc(row?.thumb ? thumbUrl(row.session, row.thumb) : "");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      else if (e.key === "ArrowLeft" && at > 0) onStep(at - 1);
      else if (e.key === "ArrowRight" && at < stills.length - 1) onStep(at + 1);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [at, stills.length, onStep, onClose]);
  if (!row) return null;
  return (
    <div role="dialog" aria-modal="true" {...FULL_PICTURE} aria-label={`Page after ${row.verb}`} className={`fixed inset-0 ${Z.toast} flex flex-col gap-2 bg-background/95 p-3`}>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm"><span className="font-mono font-medium">{row.verb}</span> <span className="text-muted-foreground">{row.target} · {at + 1} of {stills.length}</span></p>
        <IconButton label="Previous still" disabled={at === 0} onClick={() => onStep(at - 1)}><ChevronLeft aria-hidden /></IconButton>
        <IconButton label="Next still" disabled={at >= stills.length - 1} onClick={() => onStep(at + 1)}><ChevronRight aria-hidden /></IconButton>
        <IconButton label="Close picture" onClick={onClose}><X aria-hidden /></IconButton>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
        {src ? <img src={src} alt={`${row.target || "Page"} after ${row.verb}`} className="max-h-full max-w-full rounded border object-contain" /> : <p className="text-sm text-muted-foreground">Loading the picture…</p>}
      </div>
    </div>
  );
}
