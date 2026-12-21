import { useEffect, useRef, useState } from "react";
import { AudioLines, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import type { ConvDeps } from "@/lib/conversation.loop.ts";
import { labelOf, type ConvState } from "@/lib/conversation.vad.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import { resumeLeft } from "@/lib/conversation.resume.ts";
import { attachChat, dismissConversationNote, resumeConversation, sendNowConversation, sendsNow, startConversation, stopConversation, useAppConversation } from "@/lib/conversation.app.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { PAUSE_SAY } from "@/lib/conversation.pause.ts";

/** The app's one conversation (conversation.app.ts) as this chat shows it: state, the last note (and the settings link it needs), start
 *  and stop. The chat lends it its send, `working` and live box while mounted; leaving the chat does not end it (Esc, a hidden tab or
 *  leaving the page do). */
export function useConversation({ managerId, send, working, onLive }: { managerId: string; send: ConvDeps["send"]; working: boolean; onLive?: ConvDeps["onLive"] }) {
  const app = useAppConversation();
  const lent = useRef({ send, working, onLive });
  lent.current = { send, working, onLive };
  useEffect(() => attachChat(managerId, { send: (t) => lent.current.send(t), working: () => lent.current.working, onLive: (t) => lent.current.onLive?.(t) }), [managerId]);
  // It was on before this page loaded (a reload): one click resumes it (the browser needs the click for the mic and the sound).
  const [resumable, setResumable] = useState(() => resumeLeft(managerId) > 0);
  useEffect(() => {
    const left = resumeLeft(managerId);
    setResumable(left > 0);
    if (left <= 0) return;
    const t = setTimeout(() => setResumable(false), left);
    return () => clearTimeout(t);
  }, [managerId]);
  const mine = app.activeId === managerId;
  const state: ConvState = mine ? app.state : "off";
  const running = state !== "off";
  useEffect(() => { if (running) setResumable(false); }, [running]);
  const note = mine || app.activeId === null ? app.note : null;
  return {
    state,
    hearing: mine && app.hearing,
    resumable: resumable && !running,
    note: note?.text ?? null,
    noteHref: note?.href ?? null,
    pause: running ? app.pause : null,
    sendNow: sendNowConversation,
    resume: resumeConversation,
    start: () => startConversation(managerId),
    stop: stopConversation,
    dismiss: dismissConversationNote,
  };
}

/** The chip's words: with live words showing, "Listening…" while they flow and "Finishing…" while the server writes the turn down. */
export const liveLabel = (s: ConvState, hearing: boolean): string => (hearing && s === "hearing" ? "Listening…" : hearing && s === "sending" ? "Finishing…" : labelOf(s));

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

/** The conversation mic: one click and the owner and the manager take turns speaking until it is clicked again. */
export function ConversationButton({ managerId, working, send, onLive }: { managerId: string; working: boolean; send: ConvDeps["send"]; onLive?: ConvDeps["onLive"] }) {
  const conv = useConversation({ managerId, send, working, onLive });
  const on = conv.state !== "off";
  const label = conv.pause !== null ? pauseLabel(conv.pause) : liveLabel(conv.state, conv.hearing);
  const micBusy = usePlainMicBusy(); // the plain mic records: one recording at a time
  const name = on ? "End conversation" : "Conversation";
  const chip = "max-w-44 truncate rounded-full max-sm:max-w-24 border px-2 py-0.5 text-xs whitespace-nowrap text-muted-foreground";
  return (
    <span className="inline-flex items-center gap-1">
      {/* The state sits in its own slot beside the button, in the row's flow, so it never covers other composer text. A pause counting
          down turns it into a button that sends at once. */}
      {on && (conv.pause !== null
        ? <button type="button" title={SEND_NOW} onClick={conv.sendNow} className={`${chip} hover:bg-accent hover:text-accent-foreground max-sm:min-h-11`}><span role="status" aria-live="polite">{label}</span><span className="sr-only">. {SEND_NOW}</span></button>
        : <span role="status" aria-live="polite" className={chip}>{label}</span>)}
      {conv.state === "paused" && <ResumeButton onResume={conv.resume} />}
      {conv.resumable && (
        <button type="button" title={RESUME_TIP} disabled={micBusy} onClick={conv.start}
          className={`${SELECTED} rounded-full border px-2 py-0.5 text-xs whitespace-nowrap hover:opacity-90 max-sm:min-h-11`}>{RESUME_LABEL}</button>
      )}
      <Tooltip side="top" content={on ? "End the conversation (Esc)" : CONVERSATION_TIP}>
        <button type="button" aria-label={name} title={name} aria-pressed={on} disabled={micBusy && !on} onClick={on ? conv.stop : conv.start}
          className={`${VOICE_BTN} ${on ? "bg-tone-info-bg text-tone-info-fg" : ""}`}>
          <AudioLines aria-hidden className={`size-4 ${on ? "animate-pulse motion-reduce:animate-none" : ""}`} />
        </button>
      </Tooltip>
      {conv.note && (
        <span role="status" className={VOICE_NOTE}>
          <span className="flex-1">
            {conv.note}
            {conv.noteHref && <> <a href={conv.noteHref} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Open Settings › Voice</a></>}
          </span>
          <button type="button" aria-label="Dismiss" onClick={conv.dismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3" /></button>
        </span>
      )}
    </span>
  );
}
