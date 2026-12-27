import type { KeyboardEvent, ReactNode } from "react";
import { Reply, X } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import type { ReplyRef } from "../../tasks/reply.line.ts";
import { AgainButton, MatterStrip } from "@/components/matter.again.tsx";
import { ReplyTask, replyTaskName } from "@/components/reply.task.tsx";
import { topicOfStep } from "@/components/topic.tag.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { ACTION } from "@/components/workspace.message.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useAsked } from "@/lib/chat.matter.ts";
import { canReplyTo, gist, previewWords, setReply, useReply } from "@/lib/chat.reply.ts";
import { words } from "../../lang/lang.ts";

// Replying to one message: the button on it, and the strip over the message box while the reply waits to be sent.

/** Enough of a message to know it by in the button's name. */
const NAMED_CHARS = 60;

const SAY = words(
  {
    reply: "Reply", replyTo: (start: string) => `Reply to: ${start}`, replyAbout: (task: string, start: string) => `Reply to ${task}: ${start}`, strip: "Replying to", yours: "your message",
    never: "Never mind",
  },
  {
    reply: "Balas", replyTo: (start) => `Balas: ${start}`, replyAbout: (task, start) => `Balas ${task}: ${start}`, strip: "Membalas", yours: "pesan Anda",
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

/** From `sm` up the button says its word too, and grows only sideways. */
const WORDED = "text-xs sm:w-auto! sm:gap-1 sm:px-2 [@media(hover:none)]:sm:min-w-11";

/** A button that hangs in the gap is lower; one in the footer is as large as its neighbours. */
const LOW = "[@media(hover:hover)]:h-6!";
const buttonClass = (inFoot?: boolean) => (inFoot ? ACTION : `${ACTION} ${LOW}`);

/** Reply and, beside it, Discuss again. */
function Picks({ chat, to, topic, className, worded, inFoot }: { chat: string; to: ReplyRef; topic?: Topic; className: string; worded?: boolean; inFoot?: boolean }) {
  return (
    <div className={`${className} flex items-center gap-1`}>
      <Pick chat={chat} to={to} topic={topic} className="flex-none" worded={worded} inFoot={inFoot} />
      <AgainButton chat={chat} to={to} topic={topic} focus={focusComposer} className={buttonClass(inFoot)} />
    </div>
  );
}

/** The button itself: it makes `to` the pending reply. `topic`: the task the reply is about. */
function Pick({ chat, to, topic, className, worded, inFoot }: { chat: string; to: ReplyRef; topic?: Topic; className: string; worded?: boolean; inFoot?: boolean }) {
  const t = SAY();
  const start = gist(to.part ?? to.text).slice(0, NAMED_CHARS);
  const pick = () => {
    setReply(chat, { ...to, ...(topic && { task: topic.id }) });
    focusComposer();
  };
  return (
    <Tooltip side="bottom" content={t.reply} className={className}>
      <button type="button" data-reply-button onClick={pick} aria-label={topic ? t.replyAbout(replyTaskName(topic.id, topic), start) : start ? t.replyTo(start) : t.reply} className={`${buttonClass(inFoot)}${worded ? ` ${WORDED}` : ""}`}>
        <Reply aria-hidden className="size-4" />
        {worded && <span className="max-sm:hidden">{t.reply}</span>}
      </button>
    </Tooltip>
  );
}

/**
 * `mine`: the message is the owner's own. Nothing for a message whose id cannot be referred to. `line` stands beside the button, in
 * its row, so one that arrives later moves nothing. `topic`: the one task the whole message is about. `elsewhere`: a button for it
 * already stands in the message, so only the line is drawn.
 */
export function ReplyButton({ chat, message: m, mine, line, topic, elsewhere }: { chat: string; message: Source; mine: boolean; line?: ReactNode; topic?: Topic; elsewhere?: boolean }) {
  const id = m.mid ?? m.id;
  const side = mine ? "self-end" : "self-start";
  if (elsewhere || !canReplyTo(id)) return line ? <div className={`flex min-w-0 max-w-full ${side}`}>{line}</div> : null;
  const button = <Picks chat={chat} to={{ id, mine, at: sentAt(m), text: m.text }} topic={topic} className={line ? "flex-none" : `${IN_GAP} ${side}`} />;
  if (!line) return button;
  // His line holds the time, so its row has a height of its own; the button stands before it, so hidden it leaves no hole at the edge.
  return <div className={`${mine ? "" : `${IN_GAP} flex-row-reverse`} ${side} flex max-w-full min-w-0 items-center gap-1`}>{mine ? <>{button}{line}</> : <>{line}{button}</>}</div>;
}

/** The manager's whole answer, in the row of its footer. */
export function FootReplyButton({ chat, message: m, topic }: { chat: string; message: Source; topic?: Topic }) {
  const id = m.mid ?? m.id;
  return canReplyTo(id) ? <Picks chat={chat} to={{ id, mine: false, at: sentAt(m), text: m.text }} topic={topic} className="flex-none" inFoot /> : null;
}

/** Reply to one task's part of an answer; `text` is that part. `worded`: it says "Reply" where there is room. */
export function ReplyPartButton({ chat, message: m, topic, text, worded }: { chat: string; message: Source; topic: Topic; text: string; worded?: boolean }) {
  const id = m.mid ?? m.id;
  return canReplyTo(id) ? <Picks chat={chat} to={{ id, mine: false, at: sentAt(m), text: m.text, part: text }} topic={topic} worded={worded} className={`${IN_GAP} self-end`} /> : null;
}

/** `topics`: the requests the page knows, for the name of the one he replies about. */
export function ReplyStrip({ chat, name, topics }: { chat: string; name: string; topics?: readonly Topic[] }) {
  const ref = useReply(chat);
  const readOnly = useWriteMode() === false; // the chat hides the Reply buttons there; one kept from before must not show either
  useAsked(chat, readOnly, focusComposer);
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
  const { task } = ref;
  const topic = task === undefined ? undefined : topicOfStep(topics, String(task));
  const close = (
    <Tooltip side="top" content={t.never}>
      <button type="button" onClick={drop} aria-label={t.never} className={`inline-flex size-8 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 ${TOUCH}`}>
        <X aria-hidden className="size-4" />
      </button>
    </Tooltip>
  );
  if (ref.matter) return <MatterStrip chat={chat} pending={ref} topics={topics} onKeyDown={onKey} close={close} />;
  return (
    <div role="group" aria-label={`${t.strip} ${to}${task === undefined ? "" : `, ${replyTaskName(task, topic)}`}`} onKeyDown={onKey} className="mb-1.5 flex min-w-0 items-center gap-1">
      <p className="min-w-0 flex-1 truncate rounded-md bg-foreground/[0.04] px-2.5 py-1 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{t.strip} {to}:</span>{task !== undefined && <> <ReplyTask task={task} topic={topic} className="inline-flex max-w-1/2 align-bottom" /> ·</>} {previewWords(ref.part ?? ref.text)}
      </p>
      {close}
    </div>
  );
}
