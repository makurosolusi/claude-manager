import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { COMPANION_ROOT, companionHost, statusBarPx } from "@/components/companion.layer.tsx";
import { dockedBar, offAnswer, onSpeechPauseKey, SpeechButtons } from "@/components/speech.buttons.tsx";
import { raiseRegion, Toast } from "@/components/toaster.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { locateParam } from "@/lib/chat.locate.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useViewport } from "@/lib/notes.float.use.ts";
import { clipHeld, onClipHeld } from "@/lib/voice.browser.ts";
import { boxOf, covers, defaultAt, layoutMark, placeFor, readKeep, type Keep, type Point } from "@/lib/rec.place.ts";
import { askPassage, getPassage } from "@/lib/reading.follow.ts";
import { getSubtitle } from "@/lib/subtitle.store.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { listenVoice } from "@/lib/voice.keys.ts";
import { listenOutside } from "@/lib/voice.outside.ts";
import { switchReplies } from "@/lib/voice.replies.ts";
import { pauseSpeech, resumeSpeech, useSpeech, type Speech } from "@/lib/voice.stop.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// The small bar while a voice speaks or is paused (T-1141), on every page: who speaks, and speech.buttons.tsx. It takes the recorder's
// place at the top (rec.place.ts), or the free place nearest to it, and stays there until something comes under it. Like the recorder it
// lives in the browser's top layer, inside an open dialog or full-screen view, so Stop is always in reach.

const SAY = words(
  {
    region: "Voice", someone: "Your manager", speaking: (name: string) => `${name} is speaking`, paused: (name: string) => `${name} is paused`,
    isOff: (name: string) => `${name} no longer reads answers aloud.`, notOff: "The voice could not be turned off. It stopped for now.", undo: "Undo",
    hear: (name: string) => `Click to hear ${name}`, someoneWithin: "your manager", show: "Show what is read",
  },
  {
    region: "Suara", someone: "Manager Anda", speaking: (name) => `${name} sedang berbicara`, paused: (name) => `${name} dijeda`,
    isOff: (name) => `${name} tidak lagi membacakan jawaban.`, notOff: "Suara tidak bisa dimatikan. Untuk sekarang suaranya berhenti.", undo: "Batalkan",
    hear: (name) => `Klik untuk mendengar ${name}`, someoneWithin: "manager Anda", show: "Tampilkan yang dibacakan",
  },
);

/** How often it looks whether something came under it. */
const CHECK_MS = 1000;
const RECORDER = "[data-recorder]";

/** The name of the manager who speaks, as everywhere else. */
function useName(managerId: string | undefined): string {
  const row = useManagerRows()?.find((m) => m.id === managerId);
  return row ? callNameOf(row) : SAY().someone;
}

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

/** Inside the open dialog or full-screen view, else the page. */
const useHost = (): HTMLElement => useSyncExternalStore((tell) => {
  const watch = new MutationObserver(tell); // a dialog opens, closes or goes away
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  document.addEventListener("fullscreenchange", tell);
  return () => { watch.disconnect(); document.removeEventListener("fullscreenchange", tell); };
}, () => companionHost(document));

/** The bar's content. While the browser holds a clip back it offers the click instead of saying that somebody speaks. */
export function SpeechBar({ speech, name, onShow }: { speech: Speech; name: string; onShow: () => void }) {
  const t = SAY();
  const held = useSyncExternalStore(onClipHeld, clipHeld, () => false);
  const hear = held && speech.state !== "paused" ? t.hear(name === t.someone ? t.someoneWithin : name) : undefined;
  return (
    <div className={`flex max-w-[calc(100vw-12px)] items-center gap-1 rounded-full border border-tone-info-border bg-popover py-0.5 pr-1 text-popover-foreground shadow-lg ${hear ? "pl-1" : "pl-3"}`}>
      {/* Both texts take the room of the longer one, so Pause does not move when it becomes Go on. */}
      {!hear && (
        <Tooltip side="bottom" content={t.show}>
          <button type="button" onClick={onShow} className="grid max-w-48 min-w-0 cursor-pointer items-center rounded-full pr-1 text-left text-ui font-medium focus-ring hover:underline max-sm:min-h-11 max-sm:max-w-28 max-sm:leading-tight pointer-coarse:min-h-11 *:col-start-1 *:row-start-1 sm:*:truncate max-sm:*:line-clamp-2">
            <span className={speech.state === "paused" ? "invisible" : undefined}>{t.speaking(name)}</span>
            <span className={speech.state === "paused" ? undefined : "invisible"}>{t.paused(name)}</span>
          </button>
        </Tooltip>
      )}
      <SpeechButtons hear={hear} />
    </div>
  );
}

/** Where it stands: null until it is measured. It moves only when it covers something, or its own size or the window changed. */
function FloatingBar({ speech, host }: { speech: Speech; host: HTMLElement }) {
  const root = useRef<HTMLElement>(null);
  const name = useName(speech.managerId);
  const row = useManagerRows()?.find((m) => m.id === speech.managerId);
  const { vw, vh } = useViewport();
  const [at, setAt] = useState<Point | null>(null);
  const seen = useRef("");
  const place = useCallback((again: boolean) => {
    const el = root.current;
    if (!el) return;
    const mark = layoutMark(el);
    if (!again && mark === seen.current) return;
    seen.current = mark;
    const size = { w: el.offsetWidth, h: el.offsetHeight }, win = { w: innerWidth, h: innerHeight - statusBarPx() };
    const recorder = document.querySelector(RECORDER);
    const keep: Keep[] = [...readKeep(el, host !== document.body, false), ...(recorder ? [{ ...boxOf(recorder), fixed: true }] : [])];
    setAt((old) => (old && old.x + size.w <= win.w && old.y + size.h <= win.h && !keep.some((k) => covers(old, size, k)) ? old : placeFor(defaultAt(size, win), size, win, keep)));
  }, [host]);

  useLayoutEffect(() => { // into the top layer, and back on top of a view that went full screen after it
    const raise = () => { if (root.current?.isConnected) raiseRegion(root.current); };
    raise();
    document.addEventListener("fullscreenchange", raise);
    return () => document.removeEventListener("fullscreenchange", raise);
  }, [host]);
  useLayoutEffect(() => {
    place(true);
    const grown = new ResizeObserver(() => place(true));
    if (root.current) grown.observe(root.current);
    const t = setInterval(() => { if (document.visibilityState === "visible") place(false); }, CHECK_MS);
    return () => { grown.disconnect(); clearInterval(t); };
  }, [place, vw, vh]);

  return createPortal(
    <section ref={root} popover="manual" aria-label={SAY().region} data-speech="" style={{ left: at?.x ?? 0, top: at?.y ?? 0, visibility: at ? undefined : "hidden" }} className={`${COMPANION_ROOT} w-max`}>
      <SpeechBar speech={speech} name={name} onShow={() => showSpoken(speech.managerId, row)} />
    </section>, host);
}

function Shown({ speech }: { speech: Speech }) {
  const host = useHost();
  const bar = dockedBar.use();
  return bar && host.contains(bar) ? null : <FloatingBar speech={speech} host={host} />;
}

/** Undo for Turn voice off, or that it did not work. */
function OffToast({ managerId, ok }: { managerId: string; ok: boolean }) {
  const t = SAY();
  const name = useName(managerId);
  const close = useCallback(() => offAnswer.set(null), []);
  const undo = () => { switchReplies(managerId, true).catch((err: unknown) => console.warn(`voice replies: could not turn ${managerId} back on: ${(err as Error).message}`)); };
  return <Toast tone={ok ? "success" : "danger"} onClose={close} action={ok ? { label: t.undo, onClick: undo } : undefined}>{ok ? t.isOff(name) : t.notOff}</Toast>;
}

/** Mounted once in the app shell: the bar, its key, the voice keys (also from other apps), and the media keys of the keyboard or headset. */
export function SpeechControls() {
  const speech = useSpeech();
  const answer = offAnswer.use();
  const { state } = speech;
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
  return <>{state !== "idle" && <Shown speech={speech} />}{answer && <OffToast {...answer} />}</>;
}
