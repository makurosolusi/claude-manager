import { useEffect } from "react";
import { Mic, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { fmtClock, micNote, needsKey, SPEECH_SETTINGS_HREF, useMic } from "@/lib/mic.record.ts";
import { words } from "../../lang/lang.ts";
import { holdPlainMic, useConversationOn } from "@/lib/conversation.lock.ts";
import { useRecorder } from "@/lib/rec.browser.ts";
import { VOICE_BTN, VOICE_NOTE } from "@/components/conversation.button.tsx";

export interface TalkProps { onText: (text: string) => void; onLive?: (text: string) => void }

/** Dictation: the mic, whether it can start here now, and Esc to drop the clip. The text goes to `onText`, never sent by itself. */
export function useTalk({ onText, onLive }: TalkProps) {
  const mic = useMic({ onText, onLive });
  const recording = mic.state === "recording";
  const { phase } = useRecorder();
  const noting = phase === "starting" || phase === "recording"; // a note is being recorded; paused, the mic is free
  const talking = useConversationOn(); // a conversation holds the mic
  const holding = recording || mic.state === "asking";
  useEffect(() => (holding ? holdPlainMic() : undefined), [holding]); // a conversation waits meanwhile

  // Esc drops the clip; capture phase and preventDefault so the composer's Esc does not also stop the turn.
  useEffect(() => {
    if (!holding) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); mic.discard(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [holding]);
  return { mic, noting, talking };
}
export type Talk = ReturnType<typeof useTalk>;

const SAY = words(
  {
    ask: "Talk: your browser will ask to use the microphone", stopWrite: "Stop and write it down", writing: "Writing it down…", talk: "Talk",
    stopTip: "Stop and write it down (Esc discards)", noting: "A note is being recorded. Pause that recording to talk here.",
    openVoice: "Open Settings › Voice", dismiss: "Dismiss", cancel: "Cancel",
  },
  {
    ask: "Bicara: browser akan meminta izin memakai mikrofon", stopWrite: "Hentikan dan tuliskan", writing: "Menuliskan…", talk: "Bicara",
    stopTip: "Hentikan dan tuliskan (Esc membuang)", noting: "Catatan sedang direkam. Jeda rekaman itu untuk bicara di sini.",
    openVoice: "Buka Settings › Voice", dismiss: "Tutup", cancel: "Batal",
  },
);

/** The dictate button of a `useTalk`: click to talk, click again to write it down (while the mic still opens: to cancel). `tip`: its hint while it is idle. */
export function TalkButton({ talk: { mic, noting, talking }, tip: idleTip }: { talk: Talk; tip?: string }) {
  const t = SAY();
  const recording = mic.state === "recording";
  const asking = mic.state === "asking";
  const sending = mic.state === "sending";
  const label = recording ? t.stopWrite : asking ? t.cancel : sending ? t.writing : t.talk;
  const tip = recording ? t.stopTip : asking ? t.cancel : noting ? t.noting : idleTip ?? t.ask;
  return (
    <Tooltip side="top" content={tip}>
      <button type="button" data-focus-skip="" data-talk={recording ? "on" : sending ? "sending" : "idle"} aria-label={label} title={label} aria-pressed={recording} aria-busy={asking || sending || undefined} disabled={sending || ((talking || noting) && !recording && !asking)} onClick={mic.toggle}
        // In a narrow message box the time goes under the stop icon, so recording takes no more width than the mic.
        className={`${VOICE_BTN} gap-1 ${recording ? "bg-tone-danger-bg px-2 text-tone-danger-fg @max-[22rem]/box:flex-col @max-[22rem]/box:gap-0 @max-[22rem]/box:px-0" : ""}`}>
        {sending ? <ActMark act="hear" />
          : recording ? <ActMark act="speak" className="text-tone-danger-fg" /> : <Mic aria-hidden className="size-4" />}
        {recording && <span className="text-xs tabular-nums" aria-live="off">{fmtClock(mic.elapsed)}</span>}
      </button>
    </Tooltip>
  );
}

/** A mic of its own (notes); the message box has it in its voice button (voice.button.tsx). */
export function MicButton(props: TalkProps) {
  const talk = useTalk(props);
  const { mic } = talk;
  return (
    <span className="inline-flex">
      <TalkButton talk={talk} />
      {mic.message && (
        <span role="status" className={VOICE_NOTE}>
          <span className="flex-1">
            {micNote(mic.message)}
            {needsKey(mic.message, mic.code) && <> <a href={SPEECH_SETTINGS_HREF} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{SAY().openVoice}</a></>}
          </span>
          <button type="button" aria-label={SAY().dismiss} onClick={mic.dismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3" /></button>
        </span>
      )}
    </span>
  );
}
