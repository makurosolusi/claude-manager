import { useEffect, useRef, useState, type RefObject } from "react";
import { Maximize2 } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { buttonOf, ClickCounter, clientPlatform, heldButton, isCopyKey, isMacPlatform, isPasteKey, keyEvent, modifiersOf, navShortcut, wheelDeltas, type NavShortcut } from "@/lib/browser.keys.ts";
import { COPY_FAILED, writeClip } from "@/lib/browser.clip.ts";
import { mouseInput, pasteInput, scalePoint, wheelInput, type StageInput } from "@/lib/browser.view.ts";
import { useBrowserCanvas, useStageResize, VIEW_STATUS_LABEL, type ViewStatus } from "@/lib/use.browser.canvas.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";

const CHIP: Record<ViewStatus, string> = {
  live: "bg-tone-success-bg text-tone-success-fg", idle: "bg-muted text-muted-foreground", connecting: "bg-muted text-muted-foreground",
  reconnecting: "bg-tone-warning-bg text-tone-warning-fg", ended: "bg-tone-danger-bg text-tone-danger-fg",
};

/** How long the copy-failed note stays. */
const NOTE_MS = 4000;

export interface BrowserCanvasProps {
  feed: BrowserFeed | null;
  id: string;
  connected: boolean;
  /** Mouse, wheel, keys and paste go to the page: only while the owner holds control and input was not refused. No listeners otherwise. */
  input: boolean;
  /** `thumb` fills a tile (cropped at the bottom); `stage` shows the whole page with a fullscreen button. */
  variant: "thumb" | "stage";
  label: string;
  /** Shown until the first picture. */
  placeholder: string;
  /** Called for Alt+Left/Right, Cmd/Ctrl+R and Cmd/Ctrl+L instead of sending them to the page. */
  onShortcut?: (s: NavShortcut) => void;
}

/** A live session drawn on a canvas, with a status chip; on the stage, also fullscreen and (for the control holder) input. */
export function BrowserCanvas({ feed, id, connected, input, variant, label, placeholder, onShortcut }: BrowserCanvasProps) {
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
    void writeClip(feed.copy(id)).then((ok) => setNote(ok ? null : COPY_FAILED));
  };
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);
  useCanvasInput({ on: input && view.size !== null, canvas, keys, size: view.size, send: (ev) => void feed?.input(id, ev), setFocused, onShortcut, onCopy });
  useStageResize(feed, id, wrap, stage && input);
  const fullscreen = () => {
    const el = wrap.current;
    if (!el) return;
    const p = document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen();
    p.catch((err: Error) => console.warn(`browser view: fullscreen for ${id} failed: ${err.message}`));
  };
  return (
    <div ref={wrap} className={cn("relative flex size-full items-center justify-center overflow-hidden", stage && "bg-black")}>
      <canvas
        ref={canvas}
        role="img"
        aria-label={label}
        style={view.size ? { aspectRatio: `${view.size.w} / ${view.size.h}` } : undefined}
        className={cn(
          view.size ? "block" : "hidden",
          stage ? "max-h-full max-w-full" : "size-full object-cover object-top",
          input && "cursor-default touch-none",
          input && focused && "outline-2 outline-solid outline-tone-warning-fg",
        )}
      />
      {!view.size && <span className="text-xs text-muted-foreground">{placeholder}</span>}
      {note && <span role="alert" className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-2 py-1 text-xs text-white">{note}</span>}
      {input && <textarea ref={keys} aria-label="Keyboard input for the page" autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} className="sr-only" />}
      <div className="absolute right-1.5 top-1.5 flex items-center gap-1">
        <span role="status" title={`${view.stats.fps} fps · ${view.stats.kbps} KB/s`} className={cn("rounded px-1.5 py-0.5 text-[11px] font-medium", CHIP[view.status])}>{VIEW_STATUS_LABEL[view.status]}</span>
        {stage && (
          <button type="button" onClick={fullscreen} aria-label="Full screen" title="Full screen" className="rounded bg-black/60 p-1 text-white hover:bg-black/80">
            <Maximize2 aria-hidden className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

interface InputWiring {
  on: boolean;
  canvas: RefObject<HTMLCanvasElement | null>;
  keys: RefObject<HTMLTextAreaElement | null>;
  size: { w: number; h: number } | null;
  send: (ev: StageInput) => void;
  setFocused: (on: boolean) => void;
  /** Back, forward, reload and address-bar shortcuts; without it every key goes to the page. */
  onShortcut?: (s: NavShortcut) => void;
  /** The copy shortcut: asks the page for its selection (the key itself is not sent). */
  onCopy?: () => void;
}

/**
 * Native listeners while `on`: pointer (with capture and our own click count), wheel (non-passive, summed per animation
 * frame), keys and paste through a hidden textarea that takes focus on a press. Moves go once per animation frame.
 */
function useCanvasInput({ on, canvas, keys, size, send, setFocused, onShortcut, onCopy }: InputWiring): void {
  const latest = useRef({ size, send, onShortcut, onCopy });
  latest.current = { size, send, onShortcut, onCopy };
  useEffect(() => {
    const c = canvas.current;
    const k = keys.current;
    if (!on || !c || !k) return;
    const mac = isMacPlatform(clientPlatform());
    const clicks = new ClickCounter();
    const at = (e: { clientX: number; clientY: number }) => scalePoint({ x: e.clientX, y: e.clientY }, c.getBoundingClientRect(), latest.current.size ?? { w: 1, h: 1 });
    const send = (ev: StageInput | null) => { if (ev) latest.current.send(ev); };
    let move: StageInput | null = null;
    let wheel: { x: number; y: number; dx: number; dy: number; mods: number } | null = null;
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (move) send(move);
      if (wheel) send(wheelInput(wheel, wheel.dx, wheel.dy, wheel.mods));
      move = wheel = null;
    };
    const later = () => { if (!raf) raf = requestAnimationFrame(flush); };
    let pressed: { button: ReturnType<typeof buttonOf>; count: number } | null = null;

    const onDown = (e: PointerEvent) => {
      k.focus({ preventScroll: true });
      const button = buttonOf(e.button, e, mac);
      const count = clicks.press(e.clientX, e.clientY, e.timeStamp, button);
      pressed = { button, count };
      c.setPointerCapture(e.pointerId);
      flush();
      send(mouseInput("mousePressed", at(e), button, count, modifiersOf(e)));
    };
    const onUp = (e: PointerEvent) => {
      if (!pressed) return;
      flush();
      send(mouseInput("mouseReleased", at(e), pressed.button, pressed.count, modifiersOf(e)));
      pressed = null;
    };
    const onMove = (e: PointerEvent) => {
      move = mouseInput("mouseMoved", at(e), pressed?.button ?? heldButton(e.buttons), 0, modifiersOf(e));
      later();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = at(e);
      const page = latest.current.size?.h ?? 0;
      const d = wheelDeltas(e, page);
      wheel = { ...p, dx: (wheel?.dx ?? 0) + d.dx, dy: (wheel?.dy ?? 0) + d.dy, mods: modifiersOf(e) };
      later();
    };
    // A press on the canvas must not move focus off the textarea (or select text around it).
    const keepFocus = (e: MouseEvent) => e.preventDefault();
    // The right press and release already went to the page as pointer events (button "right"); no menu of ours.
    const noMenu = (e: MouseEvent) => e.preventDefault();

    const held = new Map<string, KeyboardEvent>();
    const release = () => {
      for (const e of held.values()) send(keyEvent("up", e, mac));
      held.clear();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return; // an IME is composing: compositionend brings the text
      if (isPasteKey(e, mac)) return; // the paste event brings the text
      if (isCopyKey(e, mac) && latest.current.onCopy) {
        e.preventDefault();
        e.stopPropagation();
        latest.current.onCopy();
        return;
      }
      const nav = navShortcut(e, mac);
      if (nav && latest.current.onShortcut) {
        // Browser shortcuts act on the page, not on the dashboard behind it.
        e.preventDefault();
        e.stopPropagation();
        latest.current.onShortcut(nav);
        return;
      }
      const ev = keyEvent("down", e, mac);
      if (!ev) return;
      e.preventDefault();
      held.set(e.code || e.key, e);
      send(ev);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const id = e.code || e.key;
      if (!held.has(id)) return;
      e.preventDefault();
      held.delete(id);
      send(keyEvent("up", e, mac));
      // macOS fires no keyup for keys released while Meta is held: let them all go with Meta.
      if (e.key === "Meta") release();
    };
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      send(pasteInput(e.clipboardData?.getData("text/plain") ?? ""));
    };
    const onCompositionEnd = (e: CompositionEvent) => {
      send(pasteInput(e.data));
      k.value = "";
    };
    const onFocus = () => setFocused(true);
    const onBlur = () => { release(); setFocused(false); };

    const pairs: [EventTarget, string, EventListener, AddEventListenerOptions?][] = [
      [c, "pointerdown", onDown as EventListener], [c, "pointerup", onUp as EventListener], [c, "pointercancel", onUp as EventListener],
      [c, "pointermove", onMove as EventListener], [c, "wheel", onWheel as EventListener, { passive: false }],
      [c, "mousedown", keepFocus as EventListener], [c, "contextmenu", noMenu as EventListener],
      [k, "keydown", onKeyDown as EventListener], [k, "keyup", onKeyUp as EventListener], [k, "paste", onPaste as EventListener], [k, "compositionend", onCompositionEnd as EventListener],
      [k, "focus", onFocus], [k, "blur", onBlur],
    ];
    for (const [t, type, fn, opts] of pairs) t.addEventListener(type, fn, opts);
    k.focus({ preventScroll: true });
    return () => {
      release();
      if (raf) cancelAnimationFrame(raf);
      for (const [t, type, fn] of pairs) t.removeEventListener(type, fn);
      setFocused(false);
    };
  }, [on, canvas, keys, setFocused]);
}
