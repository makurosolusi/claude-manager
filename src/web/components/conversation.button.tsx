import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Play } from "lucide-react";
import type { ConvDeps } from "@/lib/conversation.loop.ts";
import { labelOf, type ConvState } from "@/lib/conversation.vad.ts";
import { resumeLeft } from "@/lib/conversation.resume.ts";
import { attachChat, dismissConversationNote, resumeConversation, sendNowConversation, sendsNow, startConversation, stopConversation, useAppConversation } from "@/lib/conversation.app.ts";
import { PAUSE_SAY } from "@/lib/conversation.pause.ts";
import { ariaKeys } from "@/lib/shortcuts.keys.ts";
import { words } from "../../lang/lang.ts";

/** The chats whose voice buttons are drawn, one entry each: they show the state of their talk and its End. */
const drawn: string[] = [];
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
function drawChat(managerId: string): () => void {
  drawn.push(managerId);
  subs.forEach((f) => f());
  return () => { drawn.splice(drawn.indexOf(managerId), 1); subs.forEach((f) => f()); };
}
/** Whether the chat of `managerId` is drawn with its voice buttons (a page held hidden is not). */
export function useChatDrawn(managerId: string | null): boolean {
  const get = () => managerId !== null && drawn.includes(managerId);
  return useSyncExternalStore(subscribe, get, get);
}

/** The app's one conversation (conversation.app.ts) as this chat shows it: state, the last note (and the settings link it needs), start
 *  and stop. The chat lends it its send, `working` and live box while mounted; leaving the chat does not end it (Esc, a hidden tab or
 *  leaving the page do). Without a `managerId` (no chat, or one that takes no messages) it is off and lends nothing. */
export function useConversation({ managerId, send, working, onLive }: { managerId: string | undefined; send: ConvDeps["send"]; working: boolean; onLive?: ConvDeps["onLive"] }) {
  const app = useAppConversation();
  const lent = useRef({ send, working, onLive });
  lent.current = { send, working, onLive };
  useEffect(() => (managerId ? attachChat(managerId, { send: (t, spoken) => lent.current.send(t, spoken), working: () => lent.current.working, onLive: (t) => lent.current.onLive?.(t) }) : undefined), [managerId]);
  useLayoutEffect(() => (managerId ? drawChat(managerId) : undefined), [managerId]);
  // It was on before this page loaded (a reload): one click resumes it (the browser needs the click for the mic and the sound).
  const [resumable, setResumable] = useState(() => !!managerId && resumeLeft(managerId) > 0);
  useEffect(() => {
    const left = managerId ? resumeLeft(managerId) : 0;
    setResumable(left > 0);
    if (left <= 0) return;
    const t = setTimeout(() => setResumable(false), left);
    return () => clearTimeout(t);
  }, [managerId]);
  const mine = !!managerId && app.activeId === managerId;
  const state: ConvState = mine ? app.state : "off";
  const running = state !== "off";
  useEffect(() => { if (running) setResumable(false); }, [running]);
  const note = managerId && (mine || app.activeId === null) ? app.note : null;
  return {
    state,
    hearing: mine && app.hearing,
    resumable: resumable && !running,
    note: note?.text ?? null,
    noteHref: note?.href ?? null,
    pause: running ? app.pause : null,
    sendNow: sendNowConversation,
    resume: resumeConversation,
    start: () => { if (managerId) startConversation(managerId); },
    stop: stopConversation,
    dismiss: dismissConversationNote,
  };
}

/** The chip's words: with live words showing, "Listening…" while they flow; "Writing down…" while the server writes the turn down (T-877). */
export const liveLabel = (s: ConvState, hearing: boolean): string => labelOf(hearing && s === "hearing" ? "listening" : s);

/** The words of the conversation's chips and buttons. */
export const CONV_BUTTON_SAY = words(
  {
    sending: (left: number) => `Sending in ${left}…`, sendNow: "Send now (Enter)",
    start: "Start a conversation", tip: "I listen, send what you say and read the reply aloud. Esc ends it.",
    does: "I listen, send what you say and read the reply aloud, until you press End", // a phone has no Esc
    resume: "Resume conversation", resumeTip: "The conversation was on before the page reloaded: one click picks it up again",
    listen: PAUSE_SAY.resume, listenTip: PAUSE_SAY.resumeTip,
  },
  {
    sending: (left) => `Dikirim dalam ${left}…`, sendNow: "Kirim sekarang (Enter)",
    start: "Mulai percakapan", tip: "Saya mendengar, mengirim ucapan Anda, dan membacakan balasan. Esc untuk mengakhiri.",
    does: "Saya mendengar, mengirim ucapan Anda, dan membacakan balasan, sampai Anda menekan Akhiri",
    resume: "Lanjutkan percakapan", resumeTip: "Percakapan menyala sebelum halaman dimuat ulang: sekali klik untuk melanjutkan",
    listen: "Lanjutkan", listenTip: "Dengarkan lagi (atau ucapkan “manager lanjut”)",
  },
);
/** The chip while a pause counts down to sending the turn. */
export const pauseLabel = (left: number): string => CONV_BUTTON_SAY().sending(left);
export { sendsNow };

/** Composer icon button: 32 px on desktop with a visible focus ring, 44 px on phones. */
export const VOICE_BTN = "inline-flex h-8 min-w-8 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 max-sm:min-w-11";
/** A note over the composer: no `relative` wrapper, so it sits above the whole composer (WorkspaceComposer's positioned root), clear of its chips. */
export const VOICE_NOTE = "absolute right-2 bottom-full mb-2 flex w-72 max-w-[calc(100%-1rem)] items-start gap-2 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md";

/** The quiet pill beside the voice buttons. */
export const CHIP = "rounded-full bg-foreground/[0.06] px-2 py-0.5 text-xs whitespace-nowrap text-muted-foreground";
/** An offer to resume: neutral, because nothing runs yet and only what runs is lit. */
export const RESUME_CHIP = `${CHIP} hover:bg-accent hover:text-accent-foreground disabled:opacity-50 max-sm:min-h-11`;

/** Shown while paused ("manager jeda"): listens again, like saying "manager lanjut". It stands in a Tooltip that says so. */
export function ResumeButton({ onResume }: { onResume: () => void }) {
  const t = CONV_BUTTON_SAY();
  // A phone says the word too (the state chip is hidden there); a box under 22rem has no room for it: the icon alone.
  return (
    <button type="button" aria-label={t.listen} aria-keyshortcuts={ariaKeys("conversation")} onClick={onResume} className={`${RESUME_CHIP} inline-flex items-center justify-center max-sm:min-w-11 max-sm:rounded-md`}>
      <Play aria-hidden className="size-4 sm:hidden @[22rem]/box:hidden" /><span className="max-sm:@max-[22rem]/box:hidden">{t.listen}</span>
    </button>
  );
}
