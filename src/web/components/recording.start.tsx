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
import { recSay } from "@/lib/rec.recorder.ts";
import { words } from "../../lang/lang.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

const SAY = words(
  {
    tell: "Tell everyone they are being recorded.", keep: "You can use the other pages meanwhile. Keep this tab open.",
    keyBefore: "The audio is saved. For the text, add an OpenAI or OpenRouter key in ", keyLink: "Settings › Voice", keyAfter: "; it starts by itself then.",
    saving: "Saving the recording", stopTip: "Stop the recording", stop: "Stop", other: "Another recording is running. Finish it first.",
    recordTip: "Record a conversation into a new note", record: "Record", title: "Record a conversation", start: "Start recording",
  },
  {
    tell: "Beri tahu semua orang bahwa mereka direkam.", keep: "Sementara itu Anda bisa memakai halaman lain. Biarkan tab ini terbuka.",
    keyBefore: "Audionya disimpan. Untuk teksnya, tambahkan kunci OpenAI atau OpenRouter di ", keyLink: "Pengaturan › Suara", keyAfter: "; setelah itu teks dibuat sendiri.",
    saving: "Menyimpan rekaman", stopTip: "Hentikan rekaman", stop: "Hentikan", other: "Rekaman lain sedang berjalan. Selesaikan dulu.",
    recordTip: "Rekam percakapan ke catatan baru", record: "Rekam", title: "Rekam percakapan", start: "Mulai merekam",
  },
);

/** What to know before recording. `price` undefined: not loaded yet. */
export function StartFacts({ price, error }: { price: RecPrice | null | undefined; error: string | null }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium text-foreground">{t.tell}</p>
      <p>{t.keep}</p>
      {price && <p>{priceLine(price)}</p>}
      {price === null && <p>{t.keyBefore}<a href={SPEECH_SETTINGS_HREF} className="focus-ring rounded-sm underline underline-offset-2">{t.keyLink}</a>{t.keyAfter}</p>}
      {error && <p role="alert" className="text-tone-danger-fg">{recSay(error)}</p>}
    </div>
  );
}

/** What Record turns into while this tab records. */
export function StopButton({ phase, ms, onStop }: { phase: RecPhase; ms: number; onStop: () => void }) {
  return (
    <Button size="sm" variant="outline" disabled={phase === "stopping"} title={phase === "stopping" ? SAY().saving : SAY().stopTip} onClick={onStop} className="border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70 hover:text-tone-danger-fg dark:bg-tone-danger-bg dark:hover:bg-tone-danger-bg/70">
      <span aria-hidden className={cn("size-2.5 rounded-full", phase === "recording" ? "bg-tone-danger motion-safe:animate-pulse" : "border-2 border-tone-danger")} />
      <span className="tabular-nums">{fmtRecTime(ms)}</span>{SAY().stop}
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
  const t = SAY();
  const other = info?.active ? t.other : null;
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
          : <Button size="sm" variant="outline" disabled={disabled} title={t.recordTip} onClick={() => setOpen(true)}><Mic aria-hidden />{t.record}</Button>}
      </span>
      <ConfirmDialog open={open} title={t.title} body={<StartFacts price={info?.price} error={error ?? other} />} confirmLabel={t.start}
        busy={phase === "starting"} confirmDisabled={!!other} onConfirm={() => void start()} onCancel={() => setOpen(false)} />
    </>
  );
}
