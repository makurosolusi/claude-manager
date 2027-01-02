import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ActMark } from "@/components/act.mark.tsx";
import { keepFocus, offAnswer, onSpeechPauseKey, SpeechButtons } from "@/components/speech.buttons.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { locateParam } from "@/lib/chat.locate.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { Z } from "@/lib/layers.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useBoxShown } from "@/lib/speech.place.ts";
import { clipHeld, onClipHeld } from "@/lib/voice.browser.ts";
import { askPassage, getPassage } from "@/lib/reading.follow.ts";
import { getSubtitle } from "@/lib/subtitle.store.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { listenVoice } from "@/lib/voice.keys.ts";
import { listenOutside } from "@/lib/voice.outside.ts";
import { switchReplies } from "@/lib/voice.replies.ts";
import { pauseSpeech, resumeSpeech, useSpeech, type Speech } from "@/lib/voice.stop.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// A voice that speaks or is paused (T-1141): who speaks, its keys, and its controls while no message box can be seen. In a message
// box they are speech.chip.tsx. Nothing floats over the page.

export const SPEECH_SAY = words(
  {
    region: "Voice", someone: "Your manager", speaking: (name: string, at?: string) => `${name} is speaking${at ? ` on ${at}` : ""}`, paused: (name: string, at?: string) => `${name} is paused${at ? ` on ${at}` : ""}`, pausedMark: "· paused", at: (computer: string) => `on ${computer}`,
    isOff: (name: string) => `${name} no longer reads answers aloud.`, notOff: "The voice could not be turned off. It stopped for now.", undo: "Undo",
    hear: (name: string) => `Hear ${name}`, hearFull: (name: string) => `Click to hear ${name}`, someoneWithin: "your manager", show: "Show what is read",
  },
  {
    region: "Suara", someone: "Manager Anda", speaking: (name, at) => `${name} sedang berbicara${at ? ` di ${at}` : ""}`, paused: (name, at) => `${name} dijeda${at ? ` di ${at}` : ""}`, pausedMark: "· dijeda", at: (computer) => `di ${computer}`,
    isOff: (name) => `${name} tidak lagi membacakan jawaban.`, notOff: "Suara tidak bisa dimatikan. Untuk sekarang suaranya berhenti.", undo: "Batalkan",
    hear: (name) => `Dengar ${name}`, hearFull: (name) => `Klik untuk mendengar ${name}`, someoneWithin: "manager Anda", show: "Tampilkan yang dibacakan",
  },
);

/** The name of the manager who speaks, as everywhere else. */
export function useName(managerId: string | undefined): string {
  const row = useManagerRows()?.find((m) => m.id === managerId);
  return row ? callNameOf(row) : SPEECH_SAY().someone;
}

/** The browser holds the clip back until he presses something; a paused one is not offered. */
export const useHeld = (speech: Speech): boolean => useSyncExternalStore(onClipHeld, clipHeld, () => false) && speech.state !== "paused" && !speech.at;

/** Brings him to the passage being read: on the page already, or in the speaker's chat, which loads the message if it stands far back. */
export function showSpoken(managerId: string | undefined, row?: ManagerRow): void {
  askPassage();
  const { cur } = getSubtitle(), shown = getPassage();
  // Another view over a chat hides its messages.
  if (cur && shown?.id === cur.id && shown.row.isConnected && !parseHash(location.hash).params.has("view")) return;
  if (!managerId) return;
  const locate = cur?.msgId ? { locate: locateParam({ kind: "msg", id: cur.msgId, words: "" }) } : {};
  location.hash = row && isCentralRow(row) ? hashHref("/central", { chat: managerId, ...locate }) : hashHref("/workspace", { chat: managerId, root: row?.cwd, ...locate });
}

/** The line's content. While the browser holds a clip back it offers the click instead of saying that somebody speaks. */
export function SpeechBar({ speech, name, off, onShow }: { speech: Speech; name: string; /** With Turn voice off. */ off?: boolean; onShow: () => void }) {
  const t = SPEECH_SAY();
  const held = useHeld(speech);
  const paused = speech.state === "paused";
  return (
    <div onMouseDown={keepFocus} className="flex h-full min-w-0 items-stretch">
      {!held && (
        <Tooltip side="top" className="h-full min-w-0" content={t.show}>
          <button type="button" onClick={onShow} className="status-item">
            <ActMark act="speak" still={paused} className={paused ? "text-muted-foreground" : ""} />
            {/* Both texts take the room of the longer one, so Pause does not move when it becomes Go on. */}
            <span className="grid min-w-0 text-left *:col-start-1 *:row-start-1 *:truncate">
              <span className={paused ? "invisible" : undefined}>{t.speaking(name, speech.at)}</span>
              <span className={paused ? undefined : "invisible"}>{t.paused(name, speech.at)}</span>
            </span>
          </button>
        </Tooltip>
      )}
      <SpeechButtons hear={held ? t.hearFull(name === t.someone ? t.someoneWithin : name) : undefined} off={off} />
    </div>
  );
}

function Line({ speech, narrow }: { speech: Speech; narrow: boolean }) {
  const name = useName(speech.managerId);
  const row = useManagerRows()?.find((m) => m.id === speech.managerId);
  const bar = <SpeechBar speech={speech} name={name} off={!narrow} onShow={() => showSpoken(speech.managerId, row)} />;
  const label = SPEECH_SAY().region;
  return narrow
    ? <section aria-label={label} data-speech="" className={`sticky bottom-0 ${Z.nav} h-11 flex-none border-t bg-background`}>{bar}</section>
    : <div role="group" aria-label={label} data-speech="" className="flex min-w-0 items-stretch">{bar}</div>;
}

/** Where no message box can be seen: in the status bar, or on a narrow window, which has none, in a row of its own. */
export function SpeechLine({ narrow = false }: { narrow?: boolean }) {
  const speech = useSpeech();
  const boxed = useBoxShown();
  return speech.state === "idle" || boxed ? null : <Line speech={speech} narrow={narrow} />;
}

/** Undo for Turn voice off, or that it did not work. */
function OffToast({ managerId, ok }: { managerId: string; ok: boolean }) {
  const t = SPEECH_SAY();
  const name = useName(managerId);
  const close = useCallback(() => offAnswer.set(null), []);
  const undo = () => { switchReplies(managerId, true).catch((err: unknown) => console.warn(`voice replies: could not turn ${managerId} back on: ${(err as Error).message}`)); };
  return <Toast tone={ok ? "success" : "danger"} onClose={close} action={ok ? { label: t.undo, onClick: undo } : undefined}>{ok ? t.isOff(name) : t.notOff}</Toast>;
}

/** Mounted once in the app shell: the pause key, the voice keys (also from other apps), the media keys of the keyboard or headset, and Undo. */
export function SpeechControls() {
  const { state } = useSpeech();
  const answer = offAnswer.use();
  useEffect(listenVoice, []);
  const socket = useManagersSocket();
  useEffect(() => listenOutside(socket), [socket]);
  useEffect(() => {
    window.addEventListener("keydown", onSpeechPauseKey, true);
    return () => window.removeEventListener("keydown", onSpeechPauseKey, true);
  }, []);
  useEffect(() => {
    const media = navigator.mediaSession as MediaSession | undefined; // an older browser has none
    if (state === "idle" || !media) return;
    media.playbackState = state === "paused" ? "paused" : "playing";
    media.setActionHandler("pause", () => void pauseSpeech());
    media.setActionHandler("play", () => void resumeSpeech());
    return () => { media.playbackState = "none"; media.setActionHandler("pause", null); media.setActionHandler("play", null); };
  }, [state]);
  return answer && <OffToast {...answer} />;
}
