import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, PanelRight, PictureInPicture2, X, type LucideIcon } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { cn } from "@/lib/cn.ts";
import { takeEscape } from "@/lib/escape.ts";
import { Z } from "@/lib/layers.ts";
import { usePanelPlacement } from "@/lib/notes.float.use.ts";
import { escClosesTasks, OVERLAY_OPEN } from "@/lib/tasks.route.ts";
import { focusFirstField, touchScreen } from "@/lib/first.field.ts";
import { putAwayText, type BadgeMark, type FloatName } from "@/lib/workspace.floats.ts";
import { holdBack, toggleFloat, usePutAway } from "@/lib/workspace.floats.use.ts";
import { words } from "../../lang/lang.ts";

// The frame the Reminders and Jobs panels share with Notes: the same place on screen (floating, docked, or a sheet on phones),
// drag and resize, Esc to close, and a link to the full page.

/** Fields whose Esc is theirs when typed outside the panel. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";
const overlayOpen = (): boolean => !!document.querySelector("dialog[open]") || (CSS.supports?.("selector(:popover-open)") === true && !!document.querySelector(OVERLAY_OPEN));
const GRIP = "cursor-grab touch-none select-none data-[active]:cursor-grabbing";
const SAY = words(
  { again: "Show it again", dismiss: "Dismiss", full: "Open full page", float: "Float", dock: "Dock right", close: "Close", resize: (label: string) => `Resize ${label}` },
  { again: "Tampilkan lagi", dismiss: "Sembunyikan", full: "Buka halaman penuh", float: "Lepas jadi jendela", dock: "Tempel di kanan", close: "Tutup", resize: (label) => `Ubah ukuran ${label}` },
);

/** Badge colors by tone: a plain count, amber when something is due, red for a failed run. */
export const BADGE_TONE: Record<NonNullable<BadgeMark>["tone"], string> = {
  neutral: "bg-muted-foreground text-background",
  warning: "bg-tone-warning text-white dark:text-background",
  danger: "bg-tone-danger text-white",
};

/** A trigger's badge: a 16 px pill pinned to the button's corner (absolute, so the icon never moves), tabular numbers. The trigger's name says it in words. */
export function HeaderBadge({ mark }: { mark: BadgeMark }) {
  if (!mark) return null;
  return <span aria-hidden data-badge={mark.tone} className={cn("pointer-events-none absolute -top-1 -right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] leading-none font-semibold tabular-nums ring-2 ring-background", BADGE_TONE[mark.tone])}>{mark.text}</span>;
}

/** One quiet line at the foot of a panel: the one it replaced is put away, with the way back. */
export function PutAwayNote({ name, onReopen, onClose }: { name: FloatName; onReopen: () => void; onClose: () => void }) {
  return (
    <div role="status" className="flex flex-none items-center gap-2 border-t bg-muted/40 py-1 pr-6 pl-3 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">{putAwayText(name)}</span>
      <button type="button" onClick={onReopen} className="focus-ring min-h-8 rounded px-1.5 font-medium text-foreground underline underline-offset-2 max-sm:min-h-touch">{SAY().again}</button>
      <IconButton label={SAY().dismiss} onClick={onClose}><X aria-hidden className="size-3.5" /></IconButton>
    </div>
  );
}

interface PanelProps {
  id: string;
  /** The panel's name (the dialog's label and, without `title`, the heading). */
  label: string;
  fullHref: string;
  close: () => void;
  /** A back arrow before the heading (Notes: from one note to the list). */
  back?: { label: string; onClick: () => void };
  /** The heading when it differs from `label` (the open note's title). */
  title?: string;
  /** The icon of what opened the panel, before the heading. */
  icon?: LucideIcon;
  /** Children fill the body as they are, without the padded scroll box (a view that scrolls itself). */
  bare?: boolean;
  /** What the panel shows, as a word: the cursor goes to its first field when it opens and each time the word changes. null: it stays where it is. */
  cursor?: string | null;
  children: ReactNode;
}

/** A floating panel like Notes: header (drag to move), Open full page, Dock right / Float, Close (Esc); a sheet below 640 px. */
export function FloatPanel({ id, label, fullHref, close, back, title, icon: Icon, bare, cursor = "open", children }: PanelProps) {
  const { pref, sheet, active, begin, toggleDock, dockW } = usePanelPlacement();
  const box = useRef<HTMLElement>(null);
  const beside = pref.docked && !sheet;
  const { away, clear } = usePutAway();
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => (cursor === null || !box.current ? undefined : focusFirstField(box.current, sheet || touchScreen())), [cursor]); // eslint-disable-line react-hooks/exhaustive-deps -- when it opens, not when it turns into a sheet
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target instanceof Element ? e.target : null;
      // Docked, it is beside the chat and the message box keeps its Esc; floating (or a sheet), it lies on top and closes first.
      const typingOutside = beside && !!t && !box.current?.contains(t) && !!t.closest(TYPING);
      if (escClosesTasks(e, overlayOpen(), typingOutside) && takeEscape(e)) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close, beside]);
  const closeNow = useRef(close);
  closeNow.current = close;
  useEffect(() => (sheet ? holdBack(() => closeNow.current()) : undefined), [sheet]);
  const { rect, docked } = pref;
  const style = sheet ? undefined : docked ? { width: dockW } : { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
  const place = sheet ? "inset-x-0 bottom-0 top-12 rounded-t-xl" : docked ? "top-12 right-0 bottom-0 border-l" : "rounded-xl";
  return (
    <section ref={box} id={id} role="dialog" aria-label={label} tabIndex={-1} style={style} data-night-surface=""
      className={cn(`fixed ${Z.overlay} flex flex-col overflow-hidden border bg-popover text-popover-foreground shadow-2xl outline-hidden`, place, active && "select-none")}>
      <header onPointerDown={(e) => !sheet && !docked && begin(e, "move")} data-active={active === "move" ? "" : undefined}
        className={cn("flex h-11 flex-none items-center gap-1 border-b bg-muted/40 px-2", !sheet && !docked && GRIP)}>
        {back && <IconButton label={back.label} onClick={back.onClick}><ArrowLeft aria-hidden className="size-4" /></IconButton>}
        <h2 className={cn("min-w-0 flex-1 px-1 text-sm font-medium", Icon ? "flex items-center gap-1.5" : "truncate")}>
          {Icon ? <><Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate">{title ?? label}</span></> : title ?? label}
        </h2>
        <a href={fullHref} className="focus-ring inline-flex h-8 items-center gap-1 rounded-md px-2 text-meta text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-touch"><ExternalLink aria-hidden className="size-3.5" />{SAY().full}</a>
        {!sheet && <IconButton label={docked ? SAY().float : SAY().dock} pressed={docked} onClick={toggleDock}>{docked ? <PictureInPicture2 aria-hidden className="size-4" /> : <PanelRight aria-hidden className="size-4" />}</IconButton>}
        <IconButton label={SAY().close} kbd="Esc" onClick={close}><X aria-hidden className="size-4" /></IconButton>
      </header>
      {bare ? children : <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">{children}</div>}
      {away && <PutAwayNote name={away} onReopen={() => toggleFloat(away)} onClose={clear} />}
      {!sheet && !docked && <div role="separator" aria-label={SAY().resize(label)} onPointerDown={(e) => begin(e, "resize")} className="absolute right-0 bottom-0 size-5 cursor-nwse-resize touch-none after:absolute after:right-1 after:bottom-1 after:size-2.5 after:rounded-br-sm after:border-r-2 after:border-b-2 after:border-muted-foreground/60" />}
      {!sheet && docked && <div role="separator" aria-orientation="vertical" aria-label={SAY().resize(label)} onPointerDown={(e) => begin(e, "resize")} className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize touch-none hover:bg-primary/30" />}
    </section>
  );
}
