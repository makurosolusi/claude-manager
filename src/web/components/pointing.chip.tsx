import { useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { AudioLines, MousePointer2, X, type LucideIcon } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import { SentMatter } from "@/components/matter.again.tsx";
import { AnotherChat } from "@/components/pointing.need.tsx";
import { ReplyTask, replyTaskName } from "@/components/reply.task.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { askLocate } from "@/lib/chat.locate.ts";
import { previewWords } from "@/lib/chat.reply.ts";
import { getFocusPick, NEED_ROLE, onFocusPick, pickIn, setFocusPick, splitPointing, type FocusContext } from "@/lib/companion.focus.ts";
import { isChatPath, parseHash } from "@/lib/hash.route.ts";
import { splitQuote } from "@/lib/selection.actions.ts";
import { SentCards } from "@/components/workspace.paste.card.tsx";
import { splitPasted } from "../../attachments/pasted.text.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";
import { splitReply, type Reply as ReplyQuote } from "../../tasks/reply.line.ts";

// What the owner points at, as he sees it: a line at the composer before sending, and a chip under his words in the sent bubble.

const SAY = words(
  {
    byVoice: "With a note on this order",
    pointing: "Pointing at", maybe: "May be pointing at", about: "About", remove: "Remove what you point at",
    quoted: (quote: string) => `Go to what you quoted: ${quote}`,
    ownMessage: "Your message", managerMessage: "The manager's message", toMessage: (start: string) => `Go to that message: ${start}`,
    quickName: "Quick questions",
    quick: ["Where does it stand?", "What is still missing?", "What do you need from me?"],
    quickNeed: ["Explain simply", "What do you advise?", "What if I wait?"],
  },
  {
    byVoice: "Disertai catatan perintah ini",
    pointing: "Menunjuk", maybe: "Mungkin menunjuk", about: "Tentang", remove: "Hapus yang Anda tunjuk",
    quoted: (quote) => `Buka bagian yang Anda kutip: ${quote}`,
    ownMessage: "Pesan Anda", managerMessage: "Pesan manager", toMessage: (start) => `Ke pesan itu: ${start}`,
    quickName: "Pertanyaan cepat",
    quick: ["Sampai mana?", "Apa yang masih kurang?", "Apa yang perlu dari saya?"],
    quickNeed: ["Jelaskan dengan sederhana", "Apa saran Anda?", "Kalau saya tunda?"],
  },
);

/** Enough of a message to know it by in a button's name. */
const NAMED_CHARS = 60;

const CHIP = "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg bg-foreground/[0.04] text-xs text-muted-foreground";

/** His next words are about a request or something that waits for him, not about a thing on the screen. */
const isTopic = (role: string): boolean => role === "task" || role === NEED_ROLE;

/** A topic's title can name a path, and these places do not know the privacy setting: its paths stay masked on screen. */
const shownLabel = (role: string, label: string): string => (isTopic(role) ? taskText(label, undefined) : label);

export function PickChip({ pick, onRemove }: { pick: FocusContext; onRemove: () => void }) {
  const t = SAY();
  const label = shownLabel(pick.role, pick.label || pick.role);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onRemove();
  };
  return (
    <div onKeyDown={onKey} className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
      <MousePointer2 aria-hidden className="size-3.5 flex-none" />
      <p title={label} className={`min-w-0 flex-1 ${isTopic(pick.role) ? "line-clamp-2 break-words sm:line-clamp-1" : "truncate"}`}>
        <span className="font-medium text-foreground">{isTopic(pick.role) ? t.about : t.pointing}:</span> {label}
      </p>
      <Tooltip side="top" content={t.remove}>
        <button type="button" aria-label={t.remove} onClick={onRemove} className="inline-flex size-8 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 [@media(hover:none)]:size-11">
          <X aria-hidden className="size-4" />
        </button>
      </Tooltip>
    </div>
  );
}

/** One-click questions about the request he points at, or (`need`) about something that waits for him. They wrap in the row they stand in. */
export function QuickAsks({ need, onAsk }: { need?: boolean; onAsk: (question: string) => void }) {
  const t = SAY();
  return (
    <div role="group" aria-label={t.quickName} className="contents">
      {(need ? t.quickNeed : t.quick).map((q) => (
        <Button key={q} type="button" size="xs" variant="ghost" className="flex-none rounded-full bg-muted/60 px-2.5 text-muted-foreground hover:bg-muted hover:text-foreground dark:hover:bg-muted" onClick={() => onAsk(q)}>{q}</Button>
      ))}
    </div>
  );
}

/** The composer's lines for the pick that goes with the next message of `chat`; `onRemoved` puts focus back. `onAsk` (absent while the box cannot send) sends a quick question at once. */
export function PointingChip({ chat, onRemoved, onAsk }: { chat?: string; onRemoved?: () => void; onAsk?: (question: string) => void }) {
  const pick = pickIn(useSyncExternalStore(onFocusPick, getFocusPick, getFocusPick), chat);
  if (!pick) return null;
  // A second press before the chip is gone would send the question again without it.
  const ask = (q: string) => { if (getFocusPick() === pick) onAsk!(q); };
  return (
    // The right padding follows the composer bar's, so the X ends where the send button does.
    <div className="flex flex-col gap-1.5 pt-2 pr-2 pl-4 @[26rem]/box:pr-4">
      <PickChip pick={pick} onRemove={() => { setFocusPick(null); onRemoved?.(); }} />
      {isTopic(pick.role) && (
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
          {onAsk && <QuickAsks need={!!pick.need} onAsk={ask} />}
          {pick.need && chat && <AnotherChat need={pick.need} chat={chat} />}
        </div>
      )}
    </div>
  );
}

/** The part of the chat a question is about. On a chat page it is a button to that place, looked for above the message it stands in. */
function QuoteBack({ quote, find }: { quote: string; find: string }) {
  const body = <span className="line-clamp-3">{quote}</span>;
  const look = QUOTE_LOOK;
  if (typeof location === "undefined" || !isChatPath(parseHash(location.hash).path)) return <span className={look}>{body}</span>;
  const go = (e: MouseEvent) => {
    const asked = e.currentTarget.closest("li")?.id.replace(/^msg-/, "");
    if (asked) askLocate({ kind: "quote", asked, words: find });
  };
  return <button type="button" onClick={go} aria-label={SAY().quoted(quote)} className={`${look} hover:text-foreground focus-ring max-sm:min-h-11`}>{body}</button>;
}

/** What is quoted over his words: its own quiet ground. */
const QUOTE_LOOK = "mb-1.5 block w-full rounded-md bg-foreground/[0.04] px-2.5 py-1 text-left text-sm text-muted-foreground";

/** The message he replied to and the task it is about, over his own words; on a chat page a button to it, or to the part he replied to. */
function RepliedTo({ reply, topic }: { reply: ReplyQuote; topic: Topic | undefined }) {
  const { task } = reply;
  const t = SAY();
  const look = QUOTE_LOOK;
  const body = (
    <>
      <span className="block text-xs font-medium">{reply.mine ? t.ownMessage : t.managerMessage}</span>
      {task !== null && <ReplyTask task={task} topic={topic} className="text-xs" />}
      <span className="line-clamp-3">{previewWords(reply.quote)}</span>
    </>
  );
  if (typeof location === "undefined" || !isChatPath(parseHash(location.hash).path)) return <span data-reply-to={reply.id} className={look}>{body}</span>;
  const go = () => askLocate({ kind: "msg", id: reply.id, words: reply.quote, ...(reply.part && task !== null && { task }) });
  const name = `${task === null ? "" : `${replyTaskName(task, topic)}: `}${previewWords(reply.quote).slice(0, NAMED_CHARS)}`;
  return <button type="button" data-reply-to={reply.id} onClick={go} aria-label={t.toMessage(name)} className={`${look} hover:text-foreground focus-ring max-sm:min-h-11`}>{body}</button>;
}

/**
 * A sent message's text: a reply shows what it answers, a leading quote from the chat links back to its place (not when
 * `unlinked`: a message still on its way has no place yet), a trailing pointing line or voice note is a quiet chip; `children`
 * renders the words.
 * `topic`: the task a reply is about (`repliedTopic`); without it the reply shows the task's number.
 */
export function SentText({ text, topic, unlinked, children }: { text: string; topic?: Topic; unlinked?: boolean; children: (words: string) => ReactNode }) {
  // The cards come out first: nothing below may read inside what he pasted.
  const { words: typed, pasted } = splitPasted(text);
  const { text: said, pointing, voice } = splitPointing(typed);
  const { reply, text: own } = splitReply(said);
  const quoted = reply || unlinked ? null : splitQuote(said);
  const rest = quoted ? quoted.rest : own;
  const cards = pasted.length > 0 && <SentCards texts={pasted} />;
  if (!pointing && voice === null && !quoted && !reply) return <>{(!cards || typed.trim() !== "") && children(typed)}{cards}</>;
  return (
    <>
      {reply && (reply.matter ? <SentMatter reply={reply} topic={topic} /> : <RepliedTo reply={reply} topic={topic} />)}
      {quoted && <QuoteBack quote={quoted.quote} find={quoted.find} />}
      {rest && children(rest)}
      {cards}
      {(pointing || voice !== null) && (
        <span className="mt-1 flex flex-wrap justify-end gap-1">
          {voice !== null && <ByVoice note={voice} />}
          {pointing && <Pointed pointing={pointing} />}
        </span>
      )}
    </>
  );
}

function Pointed({ pointing }: { pointing: NonNullable<ReturnType<typeof splitPointing>["pointing"]> }) {
  const t = SAY();
  const lead = !pointing.sure ? t.maybe : isTopic(pointing.role) ? t.about : t.pointing;
  return (
    <span title={shownLabel(pointing.role, pointing.line)} className={`${CHIP} px-2`}>
      <MousePointer2 aria-hidden className="size-3 flex-none" />
      <span className="truncate">{lead}: {shownLabel(pointing.role, pointing.label)}</span>
    </span>
  );
}

/** A quick voice answer's note that went with his words (T-2373). */
function ByVoice({ note }: { note: string }) {
  return <VoiceChip label={SAY().byVoice} title={note} />;
}

/** The quiet chip under his words that says they were spoken; `icon` for one that says something else. */
export function VoiceChip({ label, title, icon: Icon = AudioLines }: { label: string; title?: string; icon?: LucideIcon }) {
  return (
    <span title={title} className={`${CHIP} px-2`}>
      <Icon aria-hidden className="size-3 flex-none" />
      <span className="truncate">{label}</span>
    </span>
  );
}
