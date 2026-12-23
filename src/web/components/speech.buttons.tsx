import { Pause, Play, Square, VolumeX } from "lucide-react";
import { useSyncExternalStore, type MouseEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { isRunning, useAppConversation } from "@/lib/conversation.app.ts";
import { isSpeechPauseKey, SPEECH_PAUSE_KEY } from "@/lib/shortcuts.ts";
import { putReplies, useVoiceReplies } from "@/lib/voice.replies.ts";
import { getSpeech, pauseSpeech, resumeSpeech, stopAllSpeech, useSpeech } from "@/lib/voice.stop.ts";
import { altShiftLabel } from "@/lib/workspace.floats.ts";
import { words } from "../../lang/lang.ts";

// Pause, Go on, Stop and Turn voice off for a voice that speaks (T-1141). They sit in the subtitle bar while that is on screen
// (subtitle.bar.tsx), else in the floating bar (speech.controls.tsx).

const SAY = words(
  { pause: "Pause", goOn: "Go on", stop: "Stop", off: "Turn voice off" },
  { pause: "Jeda", goOn: "Lanjutkan", stop: "Hentikan", off: "Matikan suara" },
);

/** One value both places share. */
function shared<T>(first: T) {
  let value = first;
  const subs = new Set<() => void>();
  const get = () => value;
  const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
  return { get, set: (v: T) => { value = v; subs.forEach((f) => f()); }, use: () => useSyncExternalStore(subscribe, get, get) };
}
/** The subtitle bar on screen with the buttons in it; the floating bar then stays away. */
export const dockedBar = shared<HTMLElement | null>(null);
/** The answer to Turn voice off, for the message with its Undo. */
export const offAnswer = shared<{ managerId: string; ok: boolean } | null>(null);

const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** Pauses what speaks, or goes on with what is paused. False when nothing speaks. */
const togglePause = (): boolean => (getSpeech().state === "paused" ? resumeSpeech() : pauseSpeech());

/** Alt+Shift+P, also while he writes; left alone when nothing speaks. */
export function onSpeechPauseKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.repeat || !isSpeechPauseKey(e) || !togglePause()) return;
  e.preventDefault();
}

/** Ends what is said now and the spoken replies of this manager. */
function turnOff(managerId: string): void {
  stopAllSpeech();
  putReplies(managerId, false).then(() => offAnswer.set({ managerId, ok: true }), (err: unknown) => {
    console.warn(`voice replies: could not turn off ${managerId}: ${(err as Error).message}`);
    offAnswer.set({ managerId, ok: false });
  });
}

/** A press keeps the cursor where it is, in the message box too. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

export function SpeechButtons() {
  const { state, managerId } = useSpeech();
  const conv = useAppConversation();
  const replies = useVoiceReplies(managerId).view;
  if (state === "idle") return null;
  const t = SAY();
  const paused = state === "paused";
  // Only where there is something to turn off: spoken replies of this manager, not a talk with it (that has its own End).
  const canOff = !!managerId && replies?.on === true && !(isRunning(conv) && conv.activeId === managerId);
  return (
    <div onMouseDown={keepFocus} className="flex flex-none items-center gap-1">
      <Button size="sm" variant="ghost" className="min-w-28 sm:h-7" onClick={() => void togglePause()} title={altShiftLabel(SPEECH_PAUSE_KEY, isMac())} aria-keyshortcuts={altShiftLabel(SPEECH_PAUSE_KEY, false)}>
        {paused ? <Play aria-hidden /> : <Pause aria-hidden className="fill-current" />}{paused ? t.goOn : t.pause}
      </Button>
      <Button size="sm" variant="outline" className="sm:h-7" onClick={() => void stopAllSpeech()}><Square aria-hidden className="size-3 fill-current" />{t.stop}</Button>
      {canOff && <IconButton label={t.off} onClick={() => turnOff(managerId)}><VolumeX aria-hidden className="size-4" /></IconButton>}
    </div>
  );
}
