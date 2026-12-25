import type { KeyboardEvent, ReactNode } from "react";
import { Reply, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { ACTION } from "@/components/workspace.message.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { canReplyTo, gist, previewWords, setReply, useReply } from "@/lib/chat.reply.ts";
import { words } from "../../lang/lang.ts";

// Replying to one message: the button on it, and the strip over the message box while the reply waits to be sent.

/** Enough of a message to know it by in the button's name. */
const NAMED_CHARS = 60;

const SAY = words(
  {
    reply: "Reply", replyTo: (start: string) => `Reply to: ${start}`, strip: "Replying to", yours: "your message",
    never: "Never mind",
  },
  {
    reply: "Balas", replyTo: (start) => `Balas: ${start}`, strip: "Membalas", yours: "pesan Anda",
    never: "Tidak jadi",
  },
);

export interface Source { id: string; mid?: string; text: string; ts?: string | null; at?: number }

/** A screen touched with a finger gets a 44 px target, however wide it is. */
const TOUCH = "[@media(hover:none)]:size-11";

/** With a mouse the hidden button adds no height: it hangs in the gap below its row (see `ROW` of the chat). */
const IN_GAP = "[@media(hover:hover)]:-mt-2 [@media(hover:hover)]:-mb-6";

/** When a message was sent (ISO), or null. */
export const sentAt = (m: Source): string | null => m.ts ?? (m.at ? new Date(m.at).toISOString() : null);

/**
 * `mine`: the message is the owner's own. Nothing for a message whose id cannot be referred to. `line` stands beside the button, in
 * its row, so one that arrives later moves nothing.
 */
export function ReplyButton({ chat, message: m, mine, line }: { chat: string; message: Source; mine: boolean; line?: ReactNode }) {
  const id = m.mid ?? m.id;
  const side = mine ? "self-end" : "self-start";
  if (!canReplyTo(id)) return line ? <div className={`flex min-w-0 max-w-full ${side}`}>{line}</div> : null;
  const t = SAY();
  const start = gist(m.text);
  const pick = () => {
    setReply(chat, { id, mine, at: sentAt(m), text: m.text });
    focusComposer();
  };
  const button = (
    <Tooltip side="bottom" content={t.reply} className={line ? "flex-none" : `${IN_GAP} ${side}`}>
      <button type="button" data-reply-button onClick={pick} aria-label={start ? t.replyTo(start.slice(0, NAMED_CHARS)) : t.reply} className={`${ACTION} ${TOUCH} [@media(hover:hover)]:h-6!`}>
        <Reply aria-hidden className="size-4" />
      </button>
    </Tooltip>
  );
  if (!line) return button;
  return <div className={`${IN_GAP} ${side} flex max-w-full min-w-0 items-center gap-1 ${mine ? "" : "flex-row-reverse"}`}>{line}{button}</div>;
}

export function ReplyStrip({ chat, name }: { chat: string; name: string }) {
  const ref = useReply(chat);
  const readOnly = useWriteMode() === false; // the chat hides the Reply buttons there; one kept from before must not show either
  if (readOnly || !ref) return null;
  const t = SAY();
  const drop = () => { setReply(chat, null); focusComposer(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    drop();
  };
  const to = ref.mine ? t.yours : name;
  return (
    <div role="group" aria-label={`${t.strip} ${to}`} onKeyDown={onKey} className="flex min-w-0 items-center gap-1">
      <p className="min-w-0 flex-1 truncate border-l-2 pl-2.5 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{t.strip} {to}:</span> {previewWords(ref.part ?? ref.text)}
      </p>
      <Tooltip side="top" content={t.never}>
        <button type="button" onClick={drop} aria-label={t.never} className={`inline-flex size-8 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 ${TOUCH}`}>
          <X aria-hidden className="size-4" />
        </button>
      </Tooltip>
    </div>
  );
}
