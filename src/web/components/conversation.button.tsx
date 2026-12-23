import { useEffect, useRef, useState } from "react";
import type { ConvDeps } from "@/lib/conversation.loop.ts";
import { labelOf, type ConvState } from "@/lib/conversation.vad.ts";
import { resumeLeft } from "@/lib/conversation.resume.ts";
import { attachChat, dismissConversationNote, resumeConversation, sendNowConversation, sendsNow, startConversation, stopConversation, useAppConversation } from "@/lib/conversation.app.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { PAUSE_SAY } from "@/lib/conversation.pause.ts";

/** The app's one conversation (conversation.app.ts) as this chat shows it: state, the last note (and the settings link it needs), start
 *  and stop. The chat lends it its send, `working` and live box while mounted; leaving the chat does not end it (Esc, a hidden tab or
 *  leaving the page do). Without a `managerId` (no chat, or one that takes no messages) it is off and lends nothing. */
export function useConversation({ managerId, send, working, onLive }: { managerId: string | undefined; send: ConvDeps["send"]; working: boolean; onLive?: ConvDeps["onLive"] }) {
  const app = useAppConversation();
  const lent = useRef({ send, working, onLive });
  lent.current = { send, working, onLive };
  useEffect(() => (managerId ? attachChat(managerId, { send: (t) => lent.current.send(t), working: () => lent.current.working, onLive: (t) => lent.current.onLive?.(t) }) : undefined), [managerId]);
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
export const liveLabel = (s: ConvState, hearing: boolean): string => (hearing && s === "hearing" ? "Listening…" : labelOf(s));

/** The chip while a pause counts down to sending the turn. */
export const pauseLabel = (left: number): string => `Sending in ${left}…`;
export const SEND_NOW = "Send now (Enter)";
export { sendsNow };

/** Composer icon button: 32 px on desktop with a visible focus ring, 44 px on phones. */
export const VOICE_BTN = "inline-flex h-8 min-w-8 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 max-sm:min-w-11";
/** A note over the composer: no `relative` wrapper, so it sits above the whole composer (WorkspaceComposer's positioned root), clear of its chips. */
export const VOICE_NOTE = "absolute right-2 bottom-full mb-2 flex w-72 max-w-[calc(100%-1rem)] items-start gap-2 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md";
export const CONVERSATION_TIP = "Conversation: I listen, send what you say and read the reply aloud, until you stop (Esc)";
export const RESUME_LABEL = "Resume conversation";
export const RESUME_TIP = "The conversation was on before the page reloaded: one click picks it up again";

/** Shown while paused ("manager jeda"): listens again, like saying "manager lanjut". */
export function ResumeButton({ onResume }: { onResume: () => void }) {
  return (
    <button type="button" title={PAUSE_SAY.resumeTip} onClick={onResume}
      className={`${SELECTED} rounded-full border px-2 py-0.5 text-xs whitespace-nowrap hover:opacity-90 max-sm:min-h-11`}>{PAUSE_SAY.resume}</button>
  );
}
