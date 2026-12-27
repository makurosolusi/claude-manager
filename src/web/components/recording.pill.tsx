import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { GripVertical, Pause, Play, Square } from "lucide-react";
import { COMPANION_ROOT, companionHost, statusBarPx } from "@/components/companion.layer.tsx";
import { RecWave, useQuiet } from "@/components/recording.wave.tsx";
import { RecMark } from "@/components/recording.mark.tsx";
import { raiseRegion, Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useViewport } from "@/lib/notes.float.use.ts";
import { recorder, useRecorder } from "@/lib/rec.browser.ts";
import { recSay } from "@/lib/rec.recorder.ts";
import { words } from "../../lang/lang.ts";
import { recordingState } from "@/lib/rec.client.ts";
import { fmtRecTime } from "@/lib/rec.cut.ts";
import { useHosted, warningOf, type RecKind } from "@/lib/rec.hosted.ts";
import { atOf, boxOf, clampAt, defaultAt, fractionOf, layoutMark, onScreen, placeFor, readKeep, readPlace, stepFree, writePlace, type Box, type Fraction, type Point, type Size } from "@/lib/rec.place.ts";
import { stage } from "@/lib/rec.stage.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

// The floating recorder of a running recording, on every page (app.tsx): top centre until he drags it away, off everything he clicks
// (rec.place.ts). It flies out of the button that started the recording, and at Stop into the note. Like the robot it lives in the
// browser's top layer, inside an open dialog or full-screen view, so Stop is always in reach.

/** How often it looks whether something came under it. */
const CHECK_MS = 1000;
/** After the page's layout changed, it may still load: look at everything again for this long. */
const SETTLE_MS = 3000;
/** Pointer travel before a press becomes a drag instead of a click. */
const DRAG_SLOP_PX = 5;
/** Two clicks on the handle this close together put it back. */
const DOUBLE_MS = 400;
const FLY_IN_MS = 560;
const FLY_OUT_MS = 420;
const RING_MS = 1100;
/** Width of the line under it, and its distance to the window's edge. */
const BELOW_PX = 320;
const BELOW_EDGE_PX = 8;

const reduced = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

const SAY = words(
  {
    saving: "Saving the recording…", savingState: "Saving the recording", elsewhere: (time: string) => `${time} in another tab or device`, paused: (time: string) => `Paused ${time}`,
    stoppedAt: (time: string) => `Recording stopped at ${time}`, recordingAt: (time: string) => `Recording ${time}`, pausedAt: (time: string) => `Recording paused at ${time}`,
    closed: "Recording stopped when the page closed.", move: "Move the recorder", moveTip: "Drag to move. The arrows move it too; a double click or Home puts it back",
    open: (state: string, title: string) => `${state}. Open the note: ${title}`, openTip: (title: string) => `Open the note: ${title}`,
    pause: "Pause", resume: "Resume", cont: "Continue", stop: "Stop", finish: "Finish",
    sayElsewhere: "Recording in another tab or device", sayPaused: "Recording paused", recording: "Recording", recorder: "Recorder", openNote: "Open the note",
  },
  {
    saving: "Menyimpan rekaman…", savingState: "Menyimpan rekaman", elsewhere: (time) => `${time} di tab atau perangkat lain`, paused: (time) => `Dijeda ${time}`,
    stoppedAt: (time) => `Rekaman berhenti di ${time}`, recordingAt: (time) => `Merekam ${time}`, pausedAt: (time) => `Rekaman dijeda di ${time}`,
    closed: "Rekaman berhenti saat halaman ditutup.", move: "Pindahkan perekam", moveTip: "Seret untuk memindahkan. Tombol panah juga bisa; klik dua kali atau Home mengembalikannya",
    open: (state, title) => `${state}. Buka catatan: ${title}`, openTip: (title) => `Buka catatan: ${title}`,
    pause: "Jeda", resume: "Lanjutkan", cont: "Teruskan", stop: "Hentikan", finish: "Selesaikan",
    sayElsewhere: "Merekam di tab atau perangkat lain", sayPaused: "Rekaman dijeda", recording: "Merekam", recorder: "Perekam", openNote: "Buka catatan",
  },
);

export interface PillProps {
  kind: RecKind;
  phase: "recording" | "paused" | "stopping";
  ms: number;
  note: string;
  title: string;
  /** Lines under it: warnings first. */
  warning?: string | null;
  hint?: string | null;
  busy?: boolean;
  /** Dot and time only: the open note has the big recorder. */
  compact?: boolean;
  wave: ReactNode;
  /** It stands low on the screen: the lines go above it. */
  low?: boolean;
  /** How far the lines are moved sideways to stay in the window. */
  shift?: number;
  onPause: () => void;
  onResume: () => void;
  /** Also "Finish" of a recording whose page is gone. */
  onStop: () => void;
  onHandle?: () => void;
}

/** The recorder itself. */
export function RecordingPillView({ kind, phase, ms, note, title, warning, hint, busy, compact, wave, low, shift = 0, onPause, onResume, onStop, onHandle }: PillProps) {
  const left = kind === "left", saving = phase === "stopping";
  const on = phase === "recording" && !left;
  const time = fmtRecTime(ms);
  const t = SAY();
  const shown = saving ? t.saving : kind === "elsewhere" ? t.elsewhere(time) : phase === "paused" && !left ? t.paused(time) : time;
  const state = saving ? t.savingState : left ? t.stoppedAt(time) : on ? t.recordingAt(time) : t.pausedAt(time);
  const buttons = !compact && !saving && kind !== "elsewhere";
  const btn = "rounded-full sm:h-7 max-sm:min-h-touch max-sm:min-w-touch";
  const said = compact ? [] : [left && t.closed, warning && recSay(warning)].filter(Boolean);
  return (
    <>
      <div className="flex items-center gap-1 rounded-full border border-tone-danger-border bg-popover py-0.5 pr-1 pl-0.5 text-popover-foreground shadow-lg">
        <button type="button" onClick={onHandle} aria-label={t.move} title={t.moveTip}
          className="focus-ring flex h-7 flex-none cursor-grab items-center gap-0.5 rounded-full pr-1 pl-1.5 active:cursor-grabbing max-sm:min-h-touch max-sm:min-w-touch max-sm:justify-center">
          <GripVertical aria-hidden className="size-3.5 text-fg-subtle" />
          <RecMark phase={saving ? "stopping" : on ? "recording" : "paused"} />
        </button>
        <a href={hashHref("/notes", { id: note })} draggable={false} aria-label={t.open(state, title)} title={t.openTip(title)}
          className="focus-ring flex h-7 items-center gap-2 rounded-full px-1 text-ui font-medium whitespace-nowrap tabular-nums underline-offset-4 hover:underline max-sm:min-h-touch">
          {kind === "mine" && !compact && !saving && wave}
          <span className={compact ? "pr-1" : ""}>{shown}</span>
        </a>
        {buttons && (on
          ? <Button size="sm" variant="ghost" className={cn(btn, "sm:w-7 has-[>svg]:px-0")} disabled={busy} aria-label={t.pause} title={t.pause} onClick={onPause}><Pause aria-hidden className="fill-current" /></Button>
          : <Button size="sm" variant="ghost" className={btn} disabled={busy} onClick={onResume}><Play aria-hidden />{left ? t.cont : t.resume}</Button>)}
        {buttons && <Button size="sm" variant="ghost" className={cn(btn, "border border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70 hover:text-tone-danger-fg dark:hover:bg-tone-danger-bg/70")} disabled={busy} onClick={onStop}><Square aria-hidden className="size-3 fill-current" />{left ? t.finish : t.stop}</Button>}
      </div>
      <div role="status" style={{ width: `min(${BELOW_PX}px, 100vw - ${2 * BELOW_EDGE_PX}px)`, transform: `translateX(calc(-50% + ${shift}px))` }}
        className={cn("pointer-events-none absolute left-1/2 flex justify-center", low ? "bottom-full pb-1.5" : "top-full pt-1.5")}>
        {(said.length > 0 || (hint && !compact)) && (
          <div className="flex flex-col gap-0.5 rounded-lg border bg-popover px-3 py-1.5 text-meta text-popover-foreground shadow-lg">
            {said.map((line) => <p key={String(line)} className="text-tone-warning-fg">{line}</p>)}
            {hint && <p className="text-muted-foreground">{recSay(hint)}</p>}
          </div>
        )}
      </div>
    </>
  );
}

// --- where it lives and stands

/** Inside the open dialog or full-screen view, else the page. */
const useHost = (): HTMLElement => useSyncExternalStore((tell) => {
  const watch = new MutationObserver(tell); // a dialog opens, closes or goes away
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  document.addEventListener("fullscreenchange", tell);
  return () => { watch.disconnect(); document.removeEventListener("fullscreenchange", tell); };
}, () => companionHost(document));

const samePoint = (a: Point | null, b: Point) => !!a && a.x === b.x && a.y === b.y;
const windowSize = (): Size => ({ w: innerWidth, h: innerHeight - statusBarPx() });

/** Its place: `at` (null until it is measured), and the ways to move it. `shape` changes when its full size may have. */
function usePlace(root: RefObject<HTMLDivElement | null>, compact: boolean, host: HTMLElement, shape: string) {
  const { vw, vh } = useViewport();
  const [saved, setSaved] = useState<Fraction | null>(readPlace);
  const [at, setAt] = useState<Point | null>(null);
  const [dragging, setDragging] = useState(false);
  const size = useRef<Size>({ w: 0, h: 0 });
  const moved = useRef(false);
  const busy = useRef(false);
  const seen = useRef({ mark: "", until: 0 });

  const check = useCallback((again: boolean) => {
    const el = root.current;
    if (!el || busy.current) return;
    if (!compact) size.current = { w: el.offsetWidth, h: el.offsetHeight };
    const win = windowSize(), mark = layoutMark(el), now = Date.now();
    if (mark !== seen.current.mark) seen.current = { mark, until: now + SETTLE_MS };
    else if (!again && now > seen.current.until) return;
    const keep = readKeep(el, host !== document.body, !!saved);
    const next = saved ? placeFor(atOf(saved, size.current, win), size.current, win, keep, 1) : placeFor(defaultAt(size.current, win), size.current, win, keep);
    setAt((old) => (samePoint(old, next) ? old : next));
  }, [root, compact, host, saved]);

  useLayoutEffect(() => {
    check(true);
    const t = setInterval(() => { if (document.visibilityState === "visible") check(false); }, CHECK_MS);
    return () => clearInterval(t);
  }, [check, vw, vh, shape]);

  const put = (p: Point) => { const f = fractionOf(p, size.current, windowSize()); setAt(p); setSaved(f); writePlace(f); };
  const reset = () => { setSaved(null); writePlace(null); };
  const begin = (e: ReactPointerEvent) => {
    moved.current = false;
    if (e.button !== 0 || !at) return;
    const from = { x: e.clientX, y: e.clientY };
    let last = at;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - from.x, dy = ev.clientY - from.y;
      if (!moved.current && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      moved.current = busy.current = true;
      last = clampAt({ x: at.x + dx, y: at.y + dy }, size.current, windowSize());
      setDragging(true);
      setAt(last);
    };
    const end = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      busy.current = false;
      setDragging(false);
      if (moved.current) put(last);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
  };
  const step = (dx: -1 | 0 | 1, dy: -1 | 0 | 1) => {
    if (at && root.current) put(stepFree(at, dx, dy, size.current, windowSize(), readKeep(root.current, host !== document.body, true)));
  };
  return { at, size, dragging, moved, begin, step, reset, vw, vh };
}

// --- the flights

const middle = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const toward = (from: Box, to: Box): string => {
  const a = middle(from), b = middle(to);
  return `translate(${b.x - a.x}px, ${b.y - a.y}px) scale(${Math.min(1, Math.max(0.3, to.w / from.w))})`;
};

/** One soft ring; without motion its colour only comes and goes. */
function flash(ring: HTMLElement | null): void {
  ring?.animate(reduced() ? [{ opacity: 0.9 }, { opacity: 0.9, offset: 0.7 }, { opacity: 0 }] : [{ opacity: 0.9, transform: "none" }, { opacity: 0, transform: "scale(1.18, 1.9)" }], { duration: RING_MS, easing: "ease-out" });
}

/** Out of the button at `from` to where it stands. */
function flyIn(el: HTMLElement, from: Box): Promise<unknown> {
  return el.animate([{ transform: toward(boxOf(el), from), opacity: 0.4 }, { opacity: 1, offset: 0.25 }, { transform: "none", opacity: 1 }], { duration: FLY_IN_MS, easing: "cubic-bezier(.3,.7,.2,1)" }).finished;
}

/** The recording ended: a picture of the recorder glides into its open note or its row in the list; with neither on screen it fades. */
function flyOut(el: HTMLElement, note: string): void {
  const open = [...document.querySelectorAll(`[data-rec-note="${CSS.escape(note)}"]`)].map(boxOf).map((b) => ({ ...b, h: Math.min(b.h, el.offsetHeight) }));
  const rows = [...document.querySelectorAll(`[data-key-row="${CSS.escape(note)}"]`)].map(boxOf);
  const to = [...open, ...rows].find(onScreen);
  const picture = el.cloneNode(true) as HTMLElement;
  picture.inert = true;
  picture.querySelectorAll("[role=status]").forEach((s) => s.remove());
  const frames: Keyframe[] = to && !reduced() ? [{ transform: "none", opacity: 1 }, { opacity: 0.9, offset: 0.7 }, { transform: toward(boxOf(el), to), opacity: 0 }] : [{ opacity: 1 }, { opacity: 0 }];
  queueMicrotask(() => { // after the "saved" message came up, so it flies over that
    document.body.append(picture);
    raiseRegion(picture);
    picture.animate(frames, { duration: FLY_OUT_MS, easing: "ease-in" })
      .finished.catch(() => undefined).finally(() => picture.remove()); // a cancelled animation only ends the picture earlier
  });
}

const ARROWS: Readonly<Record<string, readonly [-1 | 0 | 1, -1 | 0 | 1]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

type FloatProps = Omit<PillProps, "wave" | "low" | "shift" | "compact" | "onHandle">;
const sayOf = ({ kind, phase }: FloatProps): string =>
  kind === "left" ? "" : phase === "stopping" ? SAY().savingState : kind === "elsewhere" ? SAY().sayElsewhere : phase === "paused" ? SAY().sayPaused : SAY().recording;

/** The recorder on the page: drags, flies and keeps off things. */
function FloatingPill(p: FloatProps) {
  const root = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const host = useHost();
  const [landed, setLanded] = useState(false); // it flew in and its ring is over: he saw it, so it may shrink
  const big = useSyncExternalStore(stage.subscribe, stage.big, () => false);
  const compact = landed && big && p.kind === "mine" && p.phase !== "stopping";
  useLayoutEffect(() => { // into the top layer, and back on top of a view that went full screen after it
    const raise = () => { if (root.current?.isConnected) raiseRegion(root.current); };
    raise();
    document.addEventListener("fullscreenchange", raise);
    return () => document.removeEventListener("fullscreenchange", raise);
  }, [host]);
  const { at, size, dragging, moved, begin, step, reset, vw, vh } = usePlace(root, compact, host, `${p.kind} ${p.phase}`);

  const placed = at !== null;
  useLayoutEffect(() => {
    const el = root.current;
    if (!placed || !el) return;
    let live = true;
    let rung: ReturnType<typeof setTimeout> | undefined;
    const land = () => { if (live) { flash(ring.current); rung = setTimeout(() => setLanded(true), RING_MS); } };
    const from = stage.takeFrom();
    if (from && !reduced()) flyIn(el, from).then(land, land); else land();
    return () => { live = false; clearTimeout(rung); };
  }, [placed]);
  const { note } = p;
  useLayoutEffect(() => () => { if (root.current && recorder().snapshot().phase === "idle") flyOut(root.current, note); }, [note]);

  const tapped = useRef(0);
  const onHandle = () => {
    const now = Date.now();
    if (now - tapped.current < DOUBLE_MS) reset();
    tapped.current = now;
  };
  const onKey = (e: ReactKeyboardEvent) => {
    const arrow = ARROWS[e.key];
    if (!arrow && e.key !== "Home") return;
    e.preventDefault();
    e.stopPropagation();
    if (arrow) step(...arrow); else reset();
  };
  /** The click that ends a drag presses nothing. */
  const onClick = (e: ReactMouseEvent) => { if (moved.current) { moved.current = false; e.preventDefault(); e.stopPropagation(); } };

  const { w } = size.current, x = at?.x ?? 0;
  const center = x + w / 2, half = Math.min(BELOW_PX, vw - 2 * BELOW_EDGE_PX) / 2;
  const shift = Math.min(Math.max(center, half + BELOW_EDGE_PX), vw - half - BELOW_EDGE_PX) - center;
  // Small, it stays at the side of its full width that is nearer to the window's edge, so it never jumps.
  const side = center < vw / 3 ? "justify-start" : center > (vw * 2) / 3 ? "justify-end" : "justify-center";
  return createPortal(
    <section ref={root} popover="manual" aria-label={SAY().recorder}data-recorder="" onPointerDown={begin} onKeyDown={onKey} onClickCapture={onClick}
      style={{ left: x, top: at?.y ?? 0, ...(compact ? { width: w } : {}) }}
      className={cn(COMPANION_ROOT, "touch-none select-none", !dragging && landed && "motion-safe:transition-[left,top] motion-safe:duration-300", compact && `pointer-events-none flex ${side}`)}>
      <div className="pointer-events-auto relative w-max">
        <span ref={ring} aria-hidden className="pointer-events-none absolute inset-0 rounded-full opacity-0 ring-3 ring-tone-danger" />
        <RecordingPillView {...p} compact={compact} low={(at?.y ?? 0) > vh / 2} shift={shift} onHandle={onHandle} wave={<RecWave paused={p.phase !== "recording"} className={cn("h-6 w-18 max-sm:w-14", p.phase !== "recording" && "max-sm:hidden")} />} />
      </div>
      <span role="status" className="sr-only">{sayOf(p)}</span>
    </section>, host);
}

/** Mounted once in the app shell. */
export function RecordingPill() {
  const v = useRecorder();
  const quiet = useQuiet();
  const held = useSyncExternalStore(stage.subscribe, stage.held, () => false);
  const { phase } = v;
  const { hosted, refresh } = useHosted(phase !== "idle");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closeToast = useCallback(() => recorder().dismiss(), []);
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true); setFailed(null);
    try { setFailed(await fn()); } catch (e) { setFailed(whyFailed(e)); } finally { setBusy(false); refresh(); }
  };
  let pill: ReactNode = null;
  if (v.note && !held && (phase === "recording" || phase === "paused" || phase === "stopping")) {
    pill = <FloatingPill key={v.note} kind="mine" phase={phase} ms={v.ms} note={v.note} title={v.title} warning={warningOf(v, quiet)} hint={v.hint}
      onPause={() => void recorder().pause()} onResume={() => void recorder().resume()} onStop={() => void recorder().stop()} />;
  } else if (hosted) {
    const { active, kind } = hosted;
    pill = <FloatingPill key={active.note} kind={kind} phase={active.state} ms={active.seconds * 1000} note={active.note} title={active.title} busy={busy} warning={failed}
      onPause={() => undefined} onResume={() => void run(() => recorder().continue(active))}
      onStop={() => void run(async () => { await recordingState(active.note, "finish"); return null; })} />;
  }
  const { ended } = v;
  return (
    <>
      {pill}
      {ended && (
        <Toast tone={ended.good ? "success" : "warning"} onClose={closeToast} action={{ label: SAY().openNote, onClick: () => { location.hash = hashHref("/notes", { id: ended.note }); } }}
          autoDismissMs={ended.good ? undefined : 0}>{recSay(ended.text)}</Toast>
      )}
    </>
  );
}
