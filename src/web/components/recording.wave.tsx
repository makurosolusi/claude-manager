import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Pause, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { recorder, useRecorder } from "@/lib/rec.browser.ts";
import { fmtRecTime } from "@/lib/rec.cut.ts";
import { warningOf } from "@/lib/rec.hosted.ts";
import { recSay } from "@/lib/rec.recorder.ts";
import { words } from "../../lang/lang.ts";
import { stage } from "@/lib/rec.stage.ts";
import { KEPT, quietNow, subscribeQuiet, TICK_MS, watchWave, wave } from "@/lib/rec.wave.ts";

// The live wave of the running recording, and the big recorder in its open note. The wave is painted on a canvas outside React.

/** A bar and the space after it. */
const BAR_PX = 3;
const PITCH_PX = 5;
/** Levels in one bar of the small wave: 0.1 s. */
const SMALL_PER = 2;
/** How often the picture changes for people who asked for less motion. */
const CALM_MS = 250;
/** The colour is read again this often, so a change of theme shows. */
const COLOR_MS = 1000;

const calm = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

function draw(ctx: CanvasRenderingContext2D, w: number, h: number, now: number, wide: boolean, still: boolean): void {
  const count = Math.ceil(w / PITCH_PX) + 1;
  const per = wide ? Math.max(1, Math.round(KEPT / count)) : SMALL_PER;
  const time = per * TICK_MS;
  const shift = still ? 0 : ((now % time) / time) * PITCH_PX;
  ctx.clearRect(0, 0, w, h);
  ctx.globalAlpha = 0.4;
  ctx.fillRect(0, h / 2 - 0.5, w, 1); // the still line of silence
  ctx.globalAlpha = 1;
  ctx.beginPath();
  wave.bars(count, per, now).forEach((level, i) => {
    if (level <= 0) return;
    const tall = Math.max(BAR_PX, level * h);
    ctx.roundRect(w - (count - 1 - i) * PITCH_PX - shift, (h - tall) / 2, BAR_PX, tall, BAR_PX / 2);
  });
  ctx.fill();
}

/** The wave, as big as `className` makes it. `wide`: the last 20 seconds; else the last moments. Flat and dimmed while `paused`. */
export function RecWave({ wide = false, paused = false, className }: { wide?: boolean; paused?: boolean; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const style = getComputedStyle(canvas);
    const still = calm();
    let w = 0, h = 0, painted = -Infinity, coloured = -Infinity;
    const paint = (now: number) => {
      if (!w || (still && now - painted < CALM_MS)) return;
      painted = now;
      if (now - coloured > COLOR_MS) { ctx.fillStyle = style.color; coloured = now; }
      draw(ctx, w, h, now, wide, still);
    };
    const size = new ResizeObserver(() => {
      const dpr = devicePixelRatio || 1;
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); // also forgets scale and colour
      ctx.scale(dpr, dpr);
      painted = coloured = -Infinity;
      paint(performance.now());
    });
    size.observe(canvas);
    const stop = watchWave(paint);
    return () => { stop(); size.disconnect(); };
  }, [wide]);
  return <canvas ref={ref} aria-hidden className={cn("block text-tone-danger motion-safe:transition-opacity", paused && "opacity-40", className)} />;
}

/** True after some seconds without any sound from the recorder's microphone. */
export const useQuiet = (): boolean => useSyncExternalStore(subscribeQuiet, quietNow, () => false);

interface BigProps { phase: "recording" | "paused" | "stopping"; ms: number; warning: string | null; hint: string | null; wave: ReactNode; onPause: () => void; onResume: () => void; onStop: () => void }

const SAY = words(
  { region: "Recorder of this note", saving: "Saving the recording…", recording: "Recording", paused: "Paused", pause: "Pause", resume: "Resume", stop: "Stop", after: "The text and the summary come after Stop." },
  { region: "Perekam catatan ini", saving: "Menyimpan rekaman…", recording: "Merekam", paused: "Dijeda", pause: "Jeda", resume: "Lanjutkan", stop: "Hentikan", after: "Teks dan ringkasan muncul setelah dihentikan." },
);

/** The recorder in the open note of the running recording. */
export function RecorderBigView({ phase, ms, warning, hint, wave: picture, onPause, onResume, onStop }: BigProps) {
  const on = phase === "recording", saving = phase === "stopping";
  const t = SAY();
  return (
    <section aria-label={t.region}className="flex min-w-0 flex-col gap-2 rounded-lg border border-tone-danger-border bg-tone-danger-bg/40 p-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span aria-hidden className={cn("size-3 flex-none rounded-full", on ? "bg-tone-danger motion-safe:animate-pulse" : "border-2 border-tone-danger")} />
        <span>{saving ? t.saving : on ? t.recording : t.paused}</span>
        <span className="ml-auto text-title tabular-nums">{fmtRecTime(ms)}</span>
      </div>
      {picture}
      {!saving && (
        <div className="flex flex-wrap items-center gap-2">
          {on ? <Button size="sm" variant="outline" onClick={onPause}><Pause aria-hidden />{t.pause}</Button> : <Button size="sm" variant="outline" onClick={onResume}><Play aria-hidden />{t.resume}</Button>}
          <Button size="sm" variant="outline" onClick={onStop} className="text-tone-danger-fg"><Square aria-hidden className="fill-current" />{t.stop}</Button>
          <p className="min-w-0 flex-1 basis-40 text-meta text-muted-foreground">{t.after}</p>
        </div>
      )}
      <div role="status" className="flex flex-col gap-0.5 text-meta empty:hidden">
        {warning && <p className="text-tone-warning-fg">{recSay(warning)}</p>}
        {hint && <p className="text-muted-foreground">{recSay(hint)}</p>}
      </div>
    </section>
  );
}

/** The big recorder when this tab records note `note`, else nothing. While it is on screen the floating one is small. */
export function RecorderBig({ note }: { note: string }) {
  const v = useRecorder();
  const quiet = useQuiet();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const seen = new IntersectionObserver(([e]) => stage.setBig(!!e && e.intersectionRatio >= 0.5), { threshold: [0, 0.5, 1] });
    seen.observe(box.current);
    return () => { seen.disconnect(); stage.setBig(false); };
  }, []);
  const { phase } = v;
  if (v.note !== note || (phase !== "recording" && phase !== "paused" && phase !== "stopping")) return null;
  return (
    <div ref={box}>
      <RecorderBigView phase={phase} ms={v.ms} warning={warningOf(v, quiet)} hint={v.hint} wave={<RecWave wide paused={phase !== "recording"} className="h-16 w-full" />}
        onPause={() => void recorder().pause()} onResume={() => void recorder().resume()} onStop={() => void recorder().stop()} />
    </div>
  );
}

/** True while this tab records note `note`. */
export const useRecordsHere = (note: string): boolean => {
  const v = useRecorder();
  return v.note === note && v.phase !== "idle" && v.phase !== "starting";
};
