import { useEffect, useRef, useState } from "react";
import { AudioLines, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { createConversation, type ConvDeps } from "@/lib/conversation.loop.ts";
import { CONV_SAY, labelOf, type ConvState } from "@/lib/conversation.vad.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";

/** The conversation of one chat: state, the last note (and the settings link it needs), start and stop. Ends on Esc, a hidden tab or leaving. */
export function useConversation({ managerId, send, working }: { managerId: string; send: ConvDeps["send"]; working: boolean }) {
  const [state, setState] = useState<ConvState>("off");
  const [note, setNote] = useState<{ text: string; href: string | null } | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const workRef = useRef(working);
  workRef.current = working;
  const conv = useRef<ReturnType<typeof createConversation> | null>(null);
  useEffect(() => {
    const c = createConversation({ managerId, send: (t) => sendRef.current(t), working: () => workRef.current, onState: setState, onNote: (text, href) => setNote(text ? { text, href } : null) });
    conv.current = c;
    return () => { c.stop(); conv.current = null; };
  }, [managerId]);
  const running = state !== "off";
  useEffect(() => {
    const c = conv.current;
    if (!running || !c) return;
    const hide = () => { if (document.visibilityState === "hidden") c.stop(CONV_SAY.hidden); };
    const leave = () => c.stop(CONV_SAY.hidden);
    // Capture phase and preventDefault: the composer's Esc does not also stop the manager's turn.
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); c.stop(CONV_SAY.stopped); } };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("keydown", key, true);
    };
  }, [running]);
  return {
    state,
    note: note?.text ?? null,
    noteHref: note?.href ?? null,
    start: () => conv.current?.start(),
    stop: () => conv.current?.stop(CONV_SAY.stopped),
    dismiss: () => setNote(null),
  };
}

const BTN = "inline-flex h-8 min-w-8 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11 max-sm:min-w-11";
export const CONVERSATION_TIP = "Conversation: I listen, send what you say and read the reply aloud, until you stop (Esc)";

/** The conversation mic: one click and the owner and the manager take turns speaking until it is clicked again. */
export function ConversationButton({ managerId, working, send }: { managerId: string; working: boolean; send: ConvDeps["send"] }) {
  const conv = useConversation({ managerId, send, working });
  const on = conv.state !== "off";
  const label = labelOf(conv.state);
  const micBusy = usePlainMicBusy(); // the plain mic records: one recording at a time
  return (
    <span className="relative inline-flex">
      <Tooltip side="top" content={on ? "End the conversation (Esc)" : CONVERSATION_TIP}>
        <button type="button" aria-label={on ? "End conversation" : "Start conversation"} aria-pressed={on} disabled={micBusy && !on} onClick={on ? conv.stop : conv.start}
          className={`${BTN} ${on ? "bg-tone-info-bg text-tone-info-fg" : ""}`}>
          <AudioLines aria-hidden className={`size-4 ${on ? "animate-pulse motion-reduce:animate-none" : ""}`} />
        </button>
      </Tooltip>
      {(on || conv.note) && (
        <span className="absolute right-0 bottom-full mb-2 flex w-max max-w-[min(18rem,80vw)] flex-col items-end gap-1">
          {conv.note && (
            <span role="status" className="flex w-72 max-w-full items-start gap-2 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md">
              <span className="flex-1">
                {conv.note}
                {conv.noteHref && <> <a href={conv.noteHref} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Open Speech providers</a></>}
              </span>
              <button type="button" aria-label="Dismiss" onClick={conv.dismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3" /></button>
            </span>
          )}
          <span role="status" aria-live="polite" className={on ? "rounded-full border bg-popover px-2 py-0.5 text-xs whitespace-nowrap text-popover-foreground shadow-sm" : "sr-only"}>{label}</span>
        </span>
      )}
    </span>
  );
}
