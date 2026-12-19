import { useEffect, useRef, type ReactNode } from "react";
import { ExternalLink, PanelRight, PictureInPicture2, X } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { cn } from "@/lib/cn.ts";
import { Z } from "@/lib/layers.ts";
import { usePanelPlacement } from "@/lib/notes.float.use.ts";
import { escClosesTasks, OVERLAY_OPEN } from "@/lib/tasks.route.ts";
import { badgeText } from "@/lib/workspace.floats.ts";

// The frame the Reminders and Jobs panels share with Notes: the same place on screen (floating, docked, or a sheet on phones),
// drag and resize, Esc to close, and a link to the full page.

/** Fields whose Esc is theirs when typed outside the panel. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";
const overlayOpen = (): boolean => !!document.querySelector("dialog[open]") || (CSS.supports?.("selector(:popover-open)") === true && !!document.querySelector(OVERLAY_OPEN));
const GRIP = "cursor-grab touch-none select-none data-[active]:cursor-grabbing";

/** A count on a trigger; `danger` adds a red dot (with its words for screen readers). Nothing at zero without danger. */
export function TriggerBadge({ count, tone = "neutral", danger, dangerText }: { count: number; tone?: "neutral" | "warning" | "info"; danger?: boolean; dangerText?: string }) {
  const bg = tone === "warning" ? "bg-tone-warning" : tone === "info" ? "bg-tone-info" : "bg-muted-foreground";
  return (
    <>
      {count > 0 && <span aria-hidden className={cn("pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background", bg)}>{badgeText(count)}</span>}
      {danger && <span aria-hidden data-failed="" className="pointer-events-none absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-tone-danger ring-2 ring-background" />}
      {danger && dangerText && <span className="sr-only">{dangerText}</span>}
    </>
  );
}

interface PanelProps { id: string; label: string; fullHref: string; close: () => void; children: ReactNode }

/** A floating panel like Notes: header (drag to move), Open full page, Dock right / Float, Close (Esc); a sheet below 640 px. */
export function FloatPanel({ id, label, fullHref, close, children }: PanelProps) {
  const { pref, sheet, active, begin, toggleDock, dockW } = usePanelPlacement();
  const box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target instanceof Element ? e.target : null;
      const typingOutside = !!t && !box.current?.contains(t) && !!t.closest(TYPING);
      if (escClosesTasks(e, overlayOpen(), typingOutside)) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
  const { rect, docked } = pref;
  const style = sheet ? undefined : docked ? { width: dockW } : { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
  const place = sheet ? "inset-x-0 bottom-0 top-12 rounded-t-xl" : docked ? "top-12 right-0 bottom-0 border-l" : "rounded-xl";
  return (
    <section ref={box} id={id} role="dialog" aria-label={label} tabIndex={-1} style={style} data-night-surface=""
      className={cn(`fixed ${Z.overlay} flex flex-col overflow-hidden border bg-popover text-popover-foreground shadow-2xl outline-hidden`, place, active && "select-none")}>
      <header onPointerDown={(e) => !sheet && !docked && begin(e, "move")} data-active={active === "move" ? "" : undefined}
        className={cn("flex h-11 flex-none items-center gap-1 border-b bg-muted/40 px-2", !sheet && !docked && GRIP)}>
        <h2 className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{label}</h2>
        <a href={fullHref} className="focus-ring inline-flex h-8 items-center gap-1 rounded-md px-2 text-meta text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-touch"><ExternalLink aria-hidden className="size-3.5" />Open full page</a>
        {!sheet && <IconButton label={docked ? "Float" : "Dock right"} pressed={docked} onClick={toggleDock}>{docked ? <PictureInPicture2 aria-hidden className="size-4" /> : <PanelRight aria-hidden className="size-4" />}</IconButton>}
        <IconButton label="Close" kbd="Esc" onClick={close}><X aria-hidden className="size-4" /></IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">{children}</div>
      {!sheet && !docked && <div role="separator" aria-label={`Resize ${label}`} onPointerDown={(e) => begin(e, "resize")} className="absolute right-0 bottom-0 size-5 cursor-nwse-resize touch-none after:absolute after:right-1 after:bottom-1 after:size-2.5 after:rounded-br-sm after:border-r-2 after:border-b-2 after:border-muted-foreground/60" />}
      {!sheet && docked && <div role="separator" aria-orientation="vertical" aria-label={`Resize ${label}`} onPointerDown={(e) => begin(e, "resize")} className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize touch-none hover:bg-primary/30" />}
    </section>
  );
}
