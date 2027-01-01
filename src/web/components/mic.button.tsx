import { useCallback, useEffect, useRef } from "react";
import { Mic, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { fmtClock, micNote, needsKey, SPEECH_SETTINGS_HREF, useMic } from "@/lib/mic.record.ts";
import { words } from "../../lang/lang.ts";
import { holdPlainMic, useConversationOn } from "@/lib/conversation.lock.ts";
import { useRecorder } from "@/lib/rec.browser.ts";
import { ariaKeys, isRecording, useKeyLabel } from "@/lib/shortcuts.keys.ts";
import { offerVoice, type VoiceOffer } from "@/lib/voice.keys.ts";
import { VOICE_BTN, VOICE_NOTE } from "@/components/conversation.button.tsx";

export interface TalkProps { onText: (text: string) => void; onLive?: (text: string) => void }

/** The part of the page a mic stands in: a dialog or floating panel, else the note or the message box. */
const panelOf = (el: Element): Element => el.closest("dialog, [role=dialog]") ?? el.closest("article, [data-composer-stack]") ?? el;
/** A button that takes no click now: switched off, or in a message box folded away. */
const isOff = (el: HTMLButtonElement): boolean => el.disabled || !!el.closest("[inert]");

/** Dictation: the mic, whether it can start here now, its key, and Esc to drop the clip. The text goes to `onText`, never sent by itself.
 *  `own`: a mic beside a text of its own, not a message box. `box`: the chat of the message box, for the other voice keys. */
export function useTalk({ onText, onLive }: TalkProps, own = false, box: Pick<VoiceOffer, "managerId" | "replies"> = {}) {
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
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isRecording()) { e.preventDefault(); mic.discard(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [holding]);

  // The key does what a click on the button would, so where the button is off or not there it does nothing.
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<Element>(null); // stays known while a conversation's End button stands in its place
  const at = useCallback((el: HTMLButtonElement | null) => { button.current = el; if (el) panel.current = panelOf(el); }, []);
  const latest = useRef(mic);
  latest.current = mic;
  const chat = useRef(box);
  chat.current = box;
  useEffect(() => offerVoice({
    root: () => panel.current,
    own,
    get managerId() { return chat.current.managerId; },
    busy: () => latest.current.running() || latest.current.state !== "idle",
    said: () => latest.current.message,
    replies: () => chat.current.replies?.(),
    dictate: {
      press: () => {
        const m = latest.current;
        if (m.running()) { m.toggle(); return false; }
        return !!button.current && !isOff(button.current) && m.begin();
      },
      release: () => latest.current.finish(),
      running: () => latest.current.running(),
    },
  }), [own]);
  return { mic, noting, talking, at, press: useKeyLabel("dictate") };
}
/** What the button draws. `at` tells the key where it stands; `press` names the key, "" for none. */
export interface Talk {
  mic: Omit<ReturnType<typeof useMic>, "begin" | "finish" | "running">;
  noting: boolean;
  talking: boolean;
  at?: (el: HTMLButtonElement | null) => void;
  press?: string;
}

const SAY = words(
  {
    ask: "Talk: your browser will ask to use the microphone", stopWrite: "Stop and write it down", writing: "Writing it down…", talk: "Talk",
    stopTip: "Stop and write it down (Esc discards)", noting: "A note is being recorded. Pause that recording to talk here.",
    openVoice: "Open Settings › Voice", dismiss: "Dismiss", cancel: "Cancel", hold: "Tap, or hold while you talk",
  },
  {
    ask: "Bicara: browser akan meminta izin memakai mikrofon", stopWrite: "Hentikan dan tuliskan", writing: "Menuliskan…", talk: "Bicara",
    stopTip: "Hentikan dan tuliskan (Esc membuang)", noting: "Catatan sedang direkam. Jeda rekaman itu untuk bicara di sini.",
    openVoice: "Buka Settings › Voice", dismiss: "Tutup", cancel: "Batal", hold: "Tekan sebentar, atau tahan sambil bicara",
  },
);

/** The dictate button of a `useTalk`: click to talk, click again to write it down (while the mic still opens: to cancel). `tip`: its hint while it is idle. */
export function TalkButton({ talk: { mic, noting, talking, at, press }, tip: idleTip }: { talk: Talk; tip?: string }) {
  const t = SAY();
  const recording = mic.state === "recording";
  const asking = mic.state === "asking";
  const sending = mic.state === "sending";
  const label = recording ? t.stopWrite : asking ? t.cancel : sending ? t.writing : t.talk;
  const tip = recording ? t.stopTip : asking ? t.cancel : noting ? t.noting : idleTip ?? t.ask;
  return (
    <Tooltip side="top" content={press ? <>{tip} <kbd className="font-sans text-muted-foreground [@media(pointer:coarse)]:hidden">{press}</kbd>{tip === idleTip && <span className="mt-1 block text-muted-foreground [@media(pointer:coarse)]:hidden">{t.hold}</span>}</> : tip}>
      <button ref={at} type="button" data-focus-skip="" aria-keyshortcuts={press ? ariaKeys("dictate") : undefined} data-talk={recording ? "on" : sending ? "sending" : "idle"} aria-label={label} aria-pressed={recording} aria-busy={asking || sending || undefined} disabled={sending || ((talking || noting) && !recording && !asking)} onClick={mic.toggle}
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
  const talk = useTalk(props, true);
  const { mic } = talk;
  return (
    <span className="inline-flex">
      <TalkButton talk={talk} />
      {mic.message && (
        <span role="status" data-above-box="" className={VOICE_NOTE}>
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
