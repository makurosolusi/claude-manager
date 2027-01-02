import { Pause, Play, Square, X } from "lucide-react";
import { useSyncExternalStore, type MouseEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { isRunning, useAppConversation } from "@/lib/conversation.app.ts";
import { isSpeechPauseKey } from "@/lib/shortcuts.ts";
import { switchReplies, useVoiceReplies } from "@/lib/voice.replies.ts";
import { getSpeech, pauseSpeech, resumeSpeech, stopAllSpeech, useSpeech } from "@/lib/voice.stop.ts";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";
import { words } from "../../lang/lang.ts";

// Pause, Go on and Stop for a voice that speaks (T-1141). As icons they sit in the message box (speech.chip.tsx); with their words,
// and Turn voice off, in the line of speech.controls.tsx.

export const SPEECH_WORDS = words(
  { pause: "Pause", goOn: "Go on", stop: "Stop", skip: "Skip", off: "Turn voice off" },
  { pause: "Jeda", goOn: "Lanjutkan", stop: "Hentikan", skip: "Lewati", off: "Matikan suara" },
);

/** One value that places far apart share. */
function shared<T>(first: T) {
  let value = first;
  const subs = new Set<() => void>();
  const get = () => value;
  const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
  return { set: (v: T) => { value = v; subs.forEach((f) => f()); }, use: () => useSyncExternalStore(subscribe, get, get) };
}
/** The answer to Turn voice off, for the message with its Undo. */
export const offAnswer = shared<{ managerId: string; ok: boolean } | null>(null);

/** Pauses what speaks, or goes on with what is paused. False when nothing speaks. */
export const togglePause = (): boolean => (getSpeech().state === "paused" ? resumeSpeech() : pauseSpeech());

/** Alt+Shift+P, also while he writes; left alone when nothing speaks. */
export function onSpeechPauseKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.repeat || !isSpeechPauseKey(e) || !togglePause()) return;
  e.preventDefault();
}

/** Ends what is said now and the spoken replies of this manager. */
export function turnOff(managerId: string): void {
  stopAllSpeech();
  switchReplies(managerId, false).then(() => offAnswer.set({ managerId, ok: true }), (err: unknown) => {
    console.warn(`voice replies: could not turn off ${managerId}: ${(err as Error).message}`);
    offAnswer.set({ managerId, ok: false });
  });
}

/** A press keeps the cursor where it is, in the message box too. */
export const keepFocus = (e: MouseEvent) => e.preventDefault();

/** A button of the line: as the status bar's own. */
const ITEM = "status-item flex-none";

/** Turn voice off, only where there is something to turn off: spoken replies of this manager, not a talk with it (that has its own End).
 *  In words: a crossed speaker beside a voice that speaks looks like "sound off". */
function VoiceOff({ managerId }: { managerId?: string }) {
  const conv = useAppConversation();
  const replies = useVoiceReplies(managerId).view;
  if (!managerId || replies?.on !== true || (isRunning(conv) && conv.activeId === managerId)) return null;
  return <button type="button" className={ITEM} onClick={() => turnOff(managerId)}>{SPEECH_WORDS().off}</button>;
}

/** Pause and Stop as icons. Between two sentences nothing plays for a moment: Stop then still ends the rest.
 *  No Turn voice off: a crossed speaker beside a voice that speaks looks like "sound off", and the message box has that switch.
 *  `hear`: the browser holds the clip back; this button takes Pause's place, and Stop reads Skip, as nothing sounds yet. */
export function SpeechIcons({ paused, hear }: { paused: boolean; hear?: { text: string; label: string } }) {
  const t = SPEECH_WORDS();
  const stop = () => void stopAllSpeech({ cut: getSpeech().state === "idle" });
  return (
    <div onMouseDown={keepFocus} className="flex flex-none items-center">
      {hear ? (
        // No handler: the press itself is the gesture that releases the sound (use.voice.seen.ts). Its own key, so that press
        // never ends as a click on Pause, which takes its place.
        <Button key="hear" size="sm" variant="ghost" aria-label={hear.label} className="h-full max-w-40 min-w-0 rounded-full px-2 max-sm:min-w-11"><Play aria-hidden /><span className="truncate">{hear.text}</span></Button>
      ) : (
        <IconButton key="pause" label={paused ? t.goOn : t.pause} keyId="speech" onClick={() => void togglePause()}>{paused ? <Play aria-hidden className="size-4" /> : <Pause aria-hidden className="size-4 fill-current" />}</IconButton>
      )}
      <IconButton label={hear ? t.skip : t.stop} onPointerDown={(e) => { if (e.button === 0) stop(); }} onClick={(e) => { if (e.detail === 0) stop(); /* by the keyboard: no press before it */ }}>{hear ? <X aria-hidden className="size-4" /> : <Square aria-hidden className="size-3.5 fill-current" />}</IconButton>
    </div>
  );
}

/** `hear`: the browser holds the clip back; this button, with these words, takes Pause's place. `off`: with Turn voice off. */
export function SpeechButtons({ hear, off = true }: { hear?: string; off?: boolean }) {
  const { state, managerId } = useSpeech();
  const key = useKeyLabel("speech");
  if (state === "idle") return null;
  const t = SPEECH_WORDS();
  const paused = state === "paused";
  return (
    // On a narrow line the name is cut before these are.
    <div className={`flex items-stretch ${hear ? "min-w-0" : "flex-none"}`}>
      {hear ? (
        // No handler and its own key, as the hear button of SpeechIcons.
        <button key="hear" type="button" className={`${ITEM} max-w-56 min-w-0 flex-initial! font-medium`}><Play aria-hidden className="size-3.5 flex-none" /><span className="truncate">{hear}</span></button>
      ) : (
        <button key="pause" type="button" className={`${ITEM} min-w-20`} onClick={() => void togglePause()} title={key || undefined} aria-keyshortcuts={ariaKeys("speech")}>
          {paused ? <Play aria-hidden className="size-3.5" /> : <Pause aria-hidden className="size-3.5 fill-current" />}{paused ? t.goOn : t.pause}
        </button>
      )}
      {/* Stops on the press already: that same press releases a held clip, and the line may go before the click lands. */}
      <button type="button" className={ITEM} onPointerDown={(e) => { if (e.button === 0) stopAllSpeech(); }} onClick={() => void stopAllSpeech()}>{hear ? <X aria-hidden className="size-4" /> : <Square aria-hidden className="size-3 fill-current" />}{hear ? t.skip : t.stop}</button>
      {off && <VoiceOff managerId={managerId} />}
    </div>
  );
}
