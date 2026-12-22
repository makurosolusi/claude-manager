import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pause, Play, Square } from "lucide-react";
import type { RecActive } from "../../notes/notes.rec.types.ts";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { Z } from "@/lib/layers.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { activeRecording, recordingState } from "@/lib/rec.client.ts";
import { fmtRecTime } from "@/lib/rec.cut.ts";
import { lockHeld, recorder, rememberedNote, useRecorder } from "@/lib/rec.browser.ts";
import { REC_SAY, type RecView } from "@/lib/rec.recorder.ts";
import { FilesError, whyFailed } from "@/lib/workspace.files.ts";

// The bar of a running recording, on every page (app.tsx). It is the last row of the page column, never an overlay: the page, the chat
// box and the companion get less room instead of being covered.

/** On <html>: the height of the bar, 0px when there is none. */
const HEIGHT_VAR = "--rec-bar";
/** For the app's root: page frames that fill the window by themselves on small screens end above the bar, and a page's floating button sits above it. */
export const REC_BAR_ROOM = "max-lg:[&_main_.fixed.h-dvh]:h-[calc(100dvh-var(--rec-bar,0px))] [&_main_button.fixed]:mb-(--rec-bar,0px)";
/** For pages that scroll with the window: their own sticky bottom rows stop above the bar. */
export const REC_BAR_ROOM_STICKY = "[&_main_.sticky.bottom-0:not(dialog_*)]:bottom-(--rec-bar,0px)";

/** How often the host is asked about a recording that is not this tab's: rarely when there is none. */
const POLL_IDLE_MS = 20_000;
const POLL_ACTIVE_MS = 5000;
/** A recording that got audio this recently is still running somewhere. */
const ALIVE_MS = 20_000;

/** `mine`: this tab records it. `elsewhere`: another tab or device does. `left`: its page was closed. `paused`: nobody has the microphone. */
export type BarKind = "mine" | "elsewhere" | "left" | "paused";

/** What a recording of the host means for a tab that does not record it; null when that can't be said yet. */
export function kindOf(a: Pick<RecActive, "note" | "state">, s: { lockHeld: boolean; mineNote: string | null; seenBefore: boolean; movedAgoMs: number | null }): BarKind | null {
  if (s.lockHeld) return "elsewhere";
  if (a.state === "paused") return "paused";
  if (s.mineNote === a.note) return "left"; // this tab recorded it, and was loaded again
  if (s.movedAgoMs !== null && s.movedAgoMs < ALIVE_MS) return "elsewhere";
  return s.seenBefore ? "left" : null;
}

interface Hosted { active: RecActive; kind: BarKind }
/** The recording the host knows of while this tab records nothing. */
function useHosted(off: boolean): { hosted: Hosted | null; refresh: () => void } {
  const [hosted, setHosted] = useState<Hosted | null>(null);
  const [tick, setTick] = useState(0);
  const prev = useRef<{ active: RecActive; movedAt: number | null } | null>(null);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    if (off || denied) { setHosted(null); return; }
    let live = true;
    const load = async () => {
      let active: RecActive | null;
      try {
        ({ active } = await activeRecording());
      } catch (err) {
        if (err instanceof FilesError && (err.status === 403 || err.status === 404)) { if (live) setDenied(true); return; } // this dashboard has no recordings for this browser
        throw err;
      }
      const held = active !== null && (await lockHeld());
      if (!live) return;
      if (!active) { prev.current = null; setHosted(null); return; }
      const old = prev.current?.active.note === active.note ? prev.current : null;
      const movedAt = old && old.active.lastAt !== active.lastAt && active.state === "recording" ? Date.now() : old?.movedAt ?? null;
      prev.current = { active, movedAt };
      const kind = kindOf(active, { lockHeld: held, mineNote: rememberedNote(), seenBefore: old !== null, movedAgoMs: movedAt === null ? null : Date.now() - movedAt });
      setHosted(kind && { active, kind });
    };
    load().catch((err: unknown) => console.warn(`recording bar: ${whyFailed(err)}`));
    const stop = startVisiblePoll(load, () => (prev.current ? POLL_ACTIVE_MS : POLL_IDLE_MS));
    return () => { live = false; stop(); };
  }, [off, denied, tick]);
  return { hosted, refresh: useCallback(() => setTick((t) => t + 1), []) };
}

export interface BarProps {
  kind: BarKind;
  phase: "recording" | "paused" | "stopping";
  ms: number;
  note: string;
  title: string;
  /** Lines under the row: warnings first. */
  warning?: string | null;
  hint?: string | null;
  busy?: boolean;
  onPause: () => void;
  onResume: () => void;
  /** Also "Finish" of a recording whose page is gone. */
  onStop: () => void;
}

/** The row itself. */
export function RecordingBarView({ kind, phase, ms, note, title, warning, hint, busy, onPause, onResume, onStop }: BarProps) {
  const on = phase === "recording" && kind !== "left";
  const left = kind === "left";
  const words = left ? "Recording stopped when the page closed." : phase === "stopping" ? "Saving the recording…" : `${on ? "Recording" : "Paused"} ${fmtRecTime(ms)}`;
  const btn = "min-h-touch flex-none sm:min-h-0";
  return (
    <section aria-label="Recording" data-recording-bar="" data-composer-stack="" // the companion keeps off a composer stack, and so off this bar
      className={cn("sticky bottom-0 flex w-full flex-none flex-col gap-1 border-t bg-popover px-3 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] text-popover-foreground sm:px-4", Z.nav)}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
        <span className="flex min-w-0 items-center gap-2 max-sm:mr-auto">
          <span aria-hidden className={cn("size-3 flex-none rounded-full", on ? "bg-tone-danger motion-safe:animate-pulse" : "border-2 border-tone-danger")} />
          <span className="min-w-0 text-ui font-medium tabular-nums">{words}</span>
        </span>
        {kind === "elsewhere" ? <span className="text-ui text-muted-foreground">in another tab or device</span> : phase !== "stopping" && (
          <span className="flex flex-none gap-2">
            {on ? <Button size="sm" variant="outline" className={btn} disabled={busy} onClick={onPause}><Pause aria-hidden />Pause</Button>
              : <Button size="sm" variant="outline" className={btn} disabled={busy} onClick={onResume}><Play aria-hidden />{left ? "Continue" : "Resume"}</Button>}
            <Button size="sm" variant="outline" className={btn} disabled={busy} onClick={onStop}><Square aria-hidden className="fill-current" />{left ? "Finish" : "Stop"}</Button>
          </span>
        )}
        <a href={hashHref("/notes", { id: note })} className="focus-ring min-w-0 truncate rounded-sm text-ui text-muted-foreground underline-offset-4 hover:underline max-sm:hidden" title={`Open the note: ${title}`}>{title || "Open the note"}</a>
      </div>
      <div role="status" className="flex flex-col gap-0.5 text-meta empty:hidden">
        {warning && <p className="text-tone-warning-fg">{warning}</p>}
        {hint && <p className="text-muted-foreground">{hint}</p>}
      </div>
    </section>
  );
}

/** What the bar warns about while this tab records: no sound comes first, because that audio is gone for good; audio that can't be sent yet waits. */
export const warningOf = (v: Pick<RecView, "problem" | "muted" | "stalled">): string | null => (v.muted ? REC_SAY.muted : v.stalled ? REC_SAY.stalled : v.problem);

/** Keeps HEIGHT_VAR at the height of what it wraps. */
function Measured({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current?.firstElementChild;
    const root = document.documentElement;
    if (!el) return;
    const watch = new ResizeObserver(() => root.style.setProperty(HEIGHT_VAR, `${el.getBoundingClientRect().height}px`));
    watch.observe(el, { box: "border-box" });
    return () => { watch.disconnect(); root.style.removeProperty(HEIGHT_VAR); };
  }, []);
  return <div ref={box} className="contents">{children}</div>;
}

/** Mounted once in the app shell, as the last row of the page column. */
export function RecordingBar() {
  const v = useRecorder();
  const mine = v.phase === "recording" || v.phase === "paused" || v.phase === "stopping";
  const { hosted, refresh } = useHosted(v.phase !== "idle");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closeToast = useCallback(() => recorder().dismiss(), []);
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true); setFailed(null);
    try { setFailed(await fn()); } catch (e) { setFailed(whyFailed(e)); } finally { setBusy(false); refresh(); }
  };
  let bar: ReactNode = null;
  if (mine && v.note) {
    bar = <RecordingBarView kind="mine" phase={v.phase as BarProps["phase"]} ms={v.ms} note={v.note} title={v.title} warning={warningOf(v)} hint={v.hint}
      onPause={() => void recorder().pause()} onResume={() => void recorder().resume()} onStop={() => void recorder().stop()} />;
  } else if (hosted) {
    const { active, kind } = hosted;
    bar = <RecordingBarView kind={kind} phase={active.state} ms={active.seconds * 1000} note={active.note} title={active.title} busy={busy} warning={failed}
      onPause={() => undefined} onResume={() => void run(() => recorder().continue(active))}
      onStop={() => void run(async () => { await recordingState(active.note, "finish"); return null; })} />;
  }
  const { ended } = v;
  return (
    <>
      {bar && <Measured>{bar}</Measured>}
      {ended && (
        <Toast tone={ended.good ? "success" : "warning"} onClose={closeToast} action={{ label: "Open the note", onClick: () => { location.hash = hashHref("/notes", { id: ended.note }); } }}
          autoDismissMs={ended.good ? undefined : 0}>{ended.text}</Toast>
      )}
    </>
  );
}
