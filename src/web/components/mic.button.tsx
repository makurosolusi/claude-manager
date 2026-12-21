import { useEffect } from "react";
import { LoaderCircle, Mic, Square, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { fmtClock, needsKey, SPEECH_SETTINGS_HREF, useMic } from "@/lib/mic.record.ts";
import { holdPlainMic, useConversationOn } from "@/lib/conversation.lock.ts";

const BTN = "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11 max-sm:min-w-11";

/** The chat mic: click to talk, click again to write it down. The text goes into the box (`onText`), never sent by itself. */
export function MicButton({ onText }: { onText: (text: string) => void }) {
  const mic = useMic({ onText });
  const recording = mic.state === "recording";
  const busy = mic.state === "asking" || mic.state === "sending";
  const talking = useConversationOn(); // a conversation holds the mic
  const holding = recording || mic.state === "asking";
  useEffect(() => (holding ? holdPlainMic() : undefined), [holding]); // the Conversation button waits meanwhile

  // Esc drops the clip; capture phase and preventDefault so the composer's Esc does not also stop the turn.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); mic.discard(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording]);

  const label = recording ? "Stop and write it down" : mic.state === "sending" ? "Writing it down…" : "Talk";
  const tip = recording ? "Stop and write it down (Esc discards)" : "Talk: your browser will ask to use the microphone";
  return (
    <span className="relative inline-flex">
      <Tooltip side="top" content={tip}>
        <button type="button" aria-label={label} aria-pressed={recording} aria-busy={busy || undefined} disabled={busy || (talking && !recording)} onClick={mic.toggle}
          className={`${BTN} ${recording ? "bg-tone-danger-bg px-2 text-tone-danger-fg" : ""}`}>
          {mic.state === "sending" ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
            : recording ? <Square aria-hidden className="size-3 fill-current" /> : <Mic aria-hidden className="size-4" />}
          {recording && <span className="text-xs tabular-nums" aria-live="off">{fmtClock(mic.elapsed)}</span>}
        </button>
      </Tooltip>
      {mic.message && (
        <span role="status" className="absolute right-0 bottom-full mb-2 flex w-72 max-w-[80vw] items-start gap-2 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md">
          <span className="flex-1">
            {mic.message}
            {needsKey(mic.message, mic.code) && <> <a href={SPEECH_SETTINGS_HREF} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Open Speech providers</a></>}
          </span>
          <button type="button" aria-label="Dismiss" onClick={mic.dismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3" /></button>
        </span>
      )}
    </span>
  );
}
