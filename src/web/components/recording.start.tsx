import { useEffect, useRef, useState } from "react";
import { Mic } from "lucide-react";
import type { RecActiveResult, RecPrice, RecStartBody } from "../../notes/notes.rec.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { activeRecording, priceLine } from "@/lib/rec.client.ts";
import { recorder, useRecorder } from "@/lib/rec.browser.ts";
import { fmtRecTime } from "@/lib/rec.cut.ts";
import { boxOf } from "@/lib/rec.place.ts";
import type { RecPhase } from "@/lib/rec.recorder.ts";
import { stage } from "@/lib/rec.stage.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

/** What to know before recording. `price` undefined: not loaded yet. */
export function StartFacts({ price, error }: { price: RecPrice | null | undefined; error: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium text-foreground">Tell everyone they are being recorded.</p>
      <p>You can use the other pages meanwhile. Keep this tab open.</p>
      {price && <p>{priceLine(price)}</p>}
      {price === null && <p>The audio is saved. For the text, add an OpenAI or OpenRouter key in <a href={SPEECH_SETTINGS_HREF} className="focus-ring rounded-sm underline underline-offset-2">Settings › Voice</a>; it starts by itself then.</p>}
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
    </div>
  );
}

/** What Record turns into while this tab records. */
export function StopButton({ phase, ms, onStop }: { phase: RecPhase; ms: number; onStop: () => void }) {
  return (
    <Button size="sm" variant="outline" disabled={phase === "stopping"} title={phase === "stopping" ? "Saving the recording" : "Stop the recording"} onClick={onStop} className="border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70 hover:text-tone-danger-fg dark:bg-tone-danger-bg dark:hover:bg-tone-danger-bg/70">
      <span aria-hidden className={cn("size-2.5 rounded-full", phase === "recording" ? "bg-tone-danger motion-safe:animate-pulse" : "border-2 border-tone-danger")} />
      <span className="tabular-nums">{fmtRecTime(ms)}</span>Stop
    </Button>
  );
}

/** Where he pressed: the button in the dialog, or `other` where a click gives a button no focus (Safari). */
const pressed = (other: Element | null): Element | null => (document.activeElement instanceof HTMLButtonElement ? document.activeElement : other);

/** "Record": asks once more, starts the recorder and hands over the new note. While it records, the same button is Stop. */
export function RecordButton({ target, disabled, onStarted }: { target: RecStartBody; disabled?: boolean; onStarted: (note: string) => void }) {
  const { phase, ms } = useRecorder();
  const box = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<RecActiveResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setInfo(null); setError(null);
    activeRecording().then((r) => { if (live) setInfo(r); }, (e: unknown) => { if (live) setError(whyFailed(e)); });
    return () => { live = false; };
  }, [open]);
  const running = phase !== "idle" && phase !== "starting";
  const other = info?.active ? "Another recording is running. Finish it first." : null;
  const start = async () => {
    setError(null);
    const from = pressed(box.current);
    if (from) stage.hold(boxOf(from));
    const why = await recorder().start(target);
    if (why) { stage.drop(); setError(why); return; }
    setOpen(false);
    requestAnimationFrame(() => stage.go()); // the dialog is closed then, so the pill flies over the page itself
    const { note } = recorder().snapshot();
    if (note) onStarted(note);
  };
  return (
    <>
      <span ref={box} className="grid">
        {running ? <StopButton phase={phase} ms={ms} onStop={() => void recorder().stop()} />
          : <Button size="sm" variant="outline" disabled={disabled} title="Record a conversation into a new note" onClick={() => setOpen(true)}><Mic aria-hidden />Record</Button>}
      </span>
      <ConfirmDialog open={open} title="Record a conversation" body={<StartFacts price={info?.price} error={error ?? other} />} confirmLabel="Start recording"
        busy={phase === "starting"} confirmDisabled={!!other} onConfirm={() => void start()} onCancel={() => setOpen(false)} />
    </>
  );
}
