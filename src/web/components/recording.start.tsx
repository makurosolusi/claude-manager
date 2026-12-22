import { useEffect, useState } from "react";
import { Mic } from "lucide-react";
import type { RecActiveResult, RecPrice, RecStartBody } from "../../notes/notes.rec.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { activeRecording, priceLine } from "@/lib/rec.client.ts";
import { recorder, useRecorder } from "@/lib/rec.browser.ts";
import { REC_SAY } from "@/lib/rec.recorder.ts";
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

/** "Record": asks once more, starts the recorder and hands over the new note. */
export function RecordButton({ target, disabled, onStarted }: { target: RecStartBody; disabled?: boolean; onStarted: (note: string) => void }) {
  const { phase } = useRecorder();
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
    const why = await recorder().start(target);
    if (why) { setError(why); return; }
    setOpen(false);
    const { note } = recorder().snapshot();
    if (note) onStarted(note);
  };
  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled || running} title={running ? REC_SAY.running : "Record a conversation into a new note"} onClick={() => setOpen(true)}><Mic aria-hidden />Record</Button>
      <ConfirmDialog open={open} title="Record a conversation" body={<StartFacts price={info?.price} error={error ?? other} />} confirmLabel="Start recording"
        busy={phase === "starting"} confirmDisabled={!!other} onConfirm={() => void start()} onCancel={() => setOpen(false)} />
    </>
  );
}
