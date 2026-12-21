import { useEffect, useRef, useState } from "react";
import { AudioLines, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { createConversation, type ConvDeps } from "@/lib/conversation.loop.ts";
import { CONV_SAY, labelOf, type ConvState } from "@/lib/conversation.vad.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import { endedOnPurpose, forgetOn, rememberOn, resumeLeft } from "@/lib/conversation.resume.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { PAUSE_SAY } from "@/lib/conversation.pause.ts";

/** The conversation of one chat: state, the last note (and the settings link it needs), start and stop. Ends on Esc, a hidden tab or leaving. */
export function useConversation({ managerId, send, working, onLive }: { managerId: string; send: ConvDeps["send"]; working: boolean; onLive?: ConvDeps["onLive"] }) {
  const [state, setState] = useState<ConvState>("off");
  const [hearing, setHearing] = useState(false); // live words are flowing (or were, for the turn being written down)
  const liveRef = useRef(onLive);
  liveRef.current = onLive;
  const [note, setNote] = useState<{ text: string; href: string | null } | null>(null);
  const [pause, setPause] = useState<number | null>(null); // seconds before the pause sends the turn
  const pauseRef = useRef(pause);
  pauseRef.current = pause;
  const sendRef = useRef(send);
  sendRef.current = send;
  const workRef = useRef(working);
  workRef.current = working;
  // It was on before this page loaded (a reload): one click resumes it (the browser needs the click for the mic and the sound).
  const [resumable, setResumable] = useState(() => resumeLeft(managerId) > 0);
  useEffect(() => {
    const left = resumeLeft(managerId);
    setResumable(left > 0);
    if (left <= 0) return;
    const t = setTimeout(() => setResumable(false), left);
    return () => clearTimeout(t);
  }, [managerId]);
  const conv = useRef<ReturnType<typeof createConversation> | null>(null);
  useEffect(() => {
    const c = createConversation({ managerId, send: (t) => sendRef.current(t), working: () => workRef.current,
      onState: (s) => { setState(s); if (s !== "off") { rememberOn(managerId); setResumable(false); } },
      onNote: (text, href) => { if (endedOnPurpose(text)) forgetOn(managerId); setNote(text ? { text, href } : null); },
      onLive: liveRef.current ? (t) => { setHearing(t !== ""); liveRef.current?.(t); } : undefined, onPause: setPause });
    conv.current = c;
    return () => { c.stop(); conv.current = null; };
  }, [managerId]);
  const running = state !== "off";
  useEffect(() => {
    const c = conv.current;
    if (!running || !c) return;
    // Leaving or reloading is not the owner ending it: the time is kept, so the reloaded page offers to resume.
    const leave = () => { rememberOn(managerId); c.stop(CONV_SAY.hidden); };
    const hide = () => { if (document.visibilityState === "hidden") leave(); };
    // Capture phase and preventDefault: the composer's Esc does not also stop the manager's turn, nor its Enter send the box.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); c.stop(CONV_SAY.stopped); }
      else if (sendsNow(e, pauseRef.current)) { e.preventDefault(); e.stopPropagation(); c.sendNow(); }
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("keydown", key, true);
    };
  }, [running, managerId]);
  return {
    state,
    hearing,
    resumable: resumable && !running,
    note: note?.text ?? null,
    noteHref: note?.href ?? null,
    pause: running ? pause : null,
    sendNow: () => conv.current?.sendNow(),
    resume: () => conv.current?.resume(),
    start: () => conv.current?.start(),
    stop: () => conv.current?.stop(CONV_SAY.stopped),
    dismiss: () => setNote(null),
  };
}

/** The chip's words: with live words showing, "Listening…" while they flow and "Finishing…" while the server writes the turn down. */
export const liveLabel = (s: ConvState, hearing: boolean): string => (hearing && s === "hearing" ? "Listening…" : hearing && s === "sending" ? "Finishing…" : labelOf(s));

/** The chip while a pause counts down to sending the turn. */
export const pauseLabel = (left: number): string => `Sending in ${left}…`;
export const SEND_NOW = "Send now (Enter)";
/** A plain Enter while the pause counts down sends the turn at once. */
export const sendsNow = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing">, left: number | null): boolean =>
  left !== null && e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing;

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
