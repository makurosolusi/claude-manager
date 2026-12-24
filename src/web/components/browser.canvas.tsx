import { useEffect, useRef, useState, type RefObject } from "react";
import { Maximize2 } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { NavShortcut } from "@/lib/browser.keys.ts";
import { copyFailed, writeClip } from "@/lib/browser.clip.ts";
import { words } from "../../lang/lang.ts";
import { useCanvasInput } from "@/lib/use.canvas.input.ts";
import { useBlankWatch } from "@/lib/browser.flat.ts";
import { usePinchZoom } from "@/lib/use.pinch.zoom.ts";
import { runsOutside, useBrowserCanvas, useStageResize, viewStatusLabel, type ViewStatus } from "@/lib/use.browser.canvas.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import type { BrowserCursor } from "../../browser/browser.types.ts";
import { CursorLayer, usePointClicks } from "@/components/browser.hands.tsx";

const CHIP: Record<ViewStatus, string> = {
  live: "bg-tone-success-bg text-tone-success-fg", idle: "bg-muted text-muted-foreground", connecting: "bg-muted text-muted-foreground",
  reconnecting: "bg-tone-warning-bg text-tone-warning-fg", ended: "bg-tone-danger-bg text-tone-danger-fg",
};

const SAY = words(
  { keys: "Keyboard input for the page", full: "Full screen", manager: "Manager" },
  { keys: "Ketikan keyboard untuk halaman", full: "Layar penuh", manager: "Manager" },
);

/** How long the copy-failed note stays. */
const NOTE_MS = 4000;

export interface BrowserCanvasProps {
  feed: BrowserFeed | null;
  id: string;
  connected: boolean;
  /** Mouse, wheel, keys and paste go to the page: only while the owner holds control and input was not refused. No listeners otherwise. */
  input: boolean;
  /** `thumb` fills a tile (cropped at the bottom); `stage` shows the whole page with a fullscreen button; `zoom` shows the whole page as large as the box. */
  variant: "thumb" | "stage" | "zoom";
  label: string;
  /** Shown until the first picture. */
  placeholder: string;
  /** Called for Alt+Left/Right, Cmd/Ctrl+R and Cmd/Ctrl+L instead of sending them to the page. */
  onShortcut?: (s: NavShortcut) => void;
  /** Taking control keeps the page at the size the agent gave it; true fits the page to this view and follows its size ("Fit page to view"). */
  resize?: boolean;
  /** What the fullscreen button shows full screen: the canvas box by default, or a larger box around it (the panel's stage). */
  fullscreenRef?: RefObject<HTMLElement | null>;
  /** False hides the status chip (the panel shows its own status). */
  chip?: boolean;
  /** Extra classes on the box around the picture (the panel gives it the theme's own background instead of black). */
  className?: string;
  /** Called with true when the picture has been one flat colour for 5 s, and with false when it is not any more. */
  onBlank?: (blank: boolean) => void;
  /** The element of the agent's last action: the manager cursor is drawn on it while fresh (stage only). */
  cursor?: BrowserCursor | null;
  /** The cursor's name chip ("Manager"). */
  by?: string;
  /** Every click points instead of clicking (the Point toggle); Alt-click always points when `onPoint` is set. */
  pointing?: boolean;
  /** Called with the page point the owner pointed at. */
  onPoint?: (p: { x: number; y: number }) => void;
}

/** The chip names a problem with the picture (connecting, reconnecting, ended). "Live" and "Idle" only said whether frames were arriving on a still page, which contradicted the status pill, so the pill alone says what the agent is doing. */
export const showChip = (status: ViewStatus): boolean => status !== "live" && status !== "idle";

/** Whether the view asks the page to fit its size: only on a stage that holds control and was told to (taking control alone keeps the page as the agent had it). */
export const fitsPage = (variant: BrowserCanvasProps["variant"], input: boolean, resize: boolean): boolean => variant === "stage" && input && resize;

/** A live session drawn on a canvas, with a status chip; on the stage, also fullscreen and (for the control holder) input. */
export function BrowserCanvas({ feed, id, connected, input, variant, label, placeholder, onShortcut, resize = false, fullscreenRef, chip = true, className, onBlank, cursor, by = SAY().manager, pointing = false, onPoint }: BrowserCanvasProps) {
  const t = SAY();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const view = useBrowserCanvas(feed, id, canvas, connected);
  const [focused, setFocused] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const stage = variant === "stage";
  // Started inside the key press so the clipboard write keeps its user gesture while the page's answer travels.
  const onCopy = () => {
    if (!feed) return;
    void writeClip(feed.copy(id)).then((ok) => setNote(ok ? null : copyFailed()));
  };
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);
  useCanvasInput({ on: input && view.size !== null, canvas, keys, size: view.size, send: (ev) => void feed?.input(id, ev), setFocused, onShortcut, onCopy });
  useStageResize(feed, id, wrap, fitsPage(variant, input, resize));
  usePinchZoom(wrap, canvas, stage && !input, id);
  useBlankWatch(id, !!onBlank && view.size !== null, onBlank);
  usePointClicks({ on: stage && !!onPoint, pointing, wrap, canvas, size: view.size, onPoint: (p) => onPoint?.(p) });
  const fullscreen = () => {
    const el = fullscreenRef?.current ?? wrap.current;
    if (!el) return;
    const p = document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen();
    p.catch((err: Error) => console.warn(`browser view: fullscreen for ${id} failed: ${err.message}`));
  };
  return (
    <div ref={wrap} className={cn("relative flex size-full items-center justify-center overflow-hidden", stage && "bg-black", className)}>
      <canvas
        ref={canvas}
        role="img"
        aria-label={label}
        style={view.size ? { aspectRatio: `${view.size.w} / ${view.size.h}` } : undefined}
        className={cn(
          view.size ? "block" : "hidden",
          stage ? "max-h-full max-w-full" : variant === "zoom" ? "size-full object-contain" : "size-full object-cover object-top",
          input && "cursor-default touch-none",
          pointing && "cursor-crosshair",
          input && focused && "outline-2 outline-solid outline-tone-warning-fg",
        )}
      />
      {stage && <CursorLayer cursor={cursor} by={by} wrap={wrap} canvas={canvas} size={view.size} />}
      {!view.size && !runsOutside(view.status, id) && <span className="text-xs text-muted-foreground">{placeholder}</span>}
      {note && <span role="alert" className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-2 py-1 text-xs text-white">{note}</span>}
      {input && <textarea ref={keys} aria-label={t.keys} autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} className="sr-only" />}
      <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1">
        {chip && showChip(view.status) && <span role="status" title={`${view.stats.fps} fps · ${view.stats.kbps} KB/s`} className={cn("rounded px-1.5 py-0.5 text-[11px] font-medium", runsOutside(view.status, id) ? "bg-black/60 text-white" : CHIP[view.status])}>{viewStatusLabel(view.status, id)}</span>}
        {stage && (
          <button type="button" onClick={fullscreen} aria-label={t.full} title={t.full} className="rounded bg-black/60 p-1 text-white hover:bg-black/80">
            <Maximize2 aria-hidden className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
