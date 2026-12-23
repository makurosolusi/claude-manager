import { useEffect, useMemo, useRef } from "react";
import { ArrowDown } from "lucide-react";
import { messageAnchor } from "@/components/approval.parts.tsx";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { isHostNote, olderThanLive } from "@/components/manager.session.model.tsx";
import { isStopMark } from "@/lib/answer.facts.ts";
import { answerFor, firstUnread, READ_AFTER_MS, readAnswer, saveAnswerRead } from "@/lib/chat.read.ts";
import type { ChatState } from "@/lib/managers.model.ts";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import { isInjected } from "@/lib/workspace.notify.ts";

const NEW_ID = "chat-new";
/** What he wrote himself, not a machine's turn. */
const isOwn = (m: { role: string; text: string; own?: true }): boolean => m.role === "user" && (m.own || (!isInjected(m.text) && !isHostNote(m) && !isStopMark(m.text)));
const onScreen = () => document.visibilityState === "visible";

/** The row of answer `id`: by its anchor, else (the transcript's rows have none) the last message row of the conversation. */
const answerRow = (id: string): HTMLElement | null =>
  document.getElementById(messageAnchor(id)) ?? [...document.querySelectorAll<HTMLElement>('[data-select-source="chat"] > li[class~="group/reply"]')].at(-1) ?? null;

/**
 * The chat's scroll: pinned to the end as he follows, but an answer he did not watch being written and has not read to its end
 * (this chat's last read answer is remembered) stands at its first line, or at the "New" line when he missed more than that one.
 * `standing`: it does so now, with nothing newer under it. `newAt`: the message "New" stands before, for this visit.
 */
export function useAnswerScroll(chatId: string, chat: ChatState, earlier: readonly UiMessage[]) {
  /** Answers he saw being written, at the end of a page he was on. */
  const watched = useRef(new Set<string>());
  const answer = useMemo(() => answerFor(chat.messages, earlier, chat.turn === "running"), [chat.messages, earlier, chat.turn]);
  const mark = answer?.mark;
  const fresh = () => !!answer && !watched.current.has(answer.id) && readAnswer(chatId) !== answer.mark;
  const news = useRef<{ mark?: string; id: string | null }>({ id: null });
  // While rendering, so the line is on the page when the view is put there. It stays for the visit, until he writes himself.
  if (mark && news.current.mark !== mark) news.current = { mark, id: fresh() ? firstUnread([...olderThanLive(earlier, chat), ...chat.messages], readAnswer(chatId), isOwn) : null };
  const last = chat.messages.at(-1);
  if (last && isOwn(last)) news.current.id = null;
  // Known by its text, not its id: a chat that goes to sleep shows the same answer from the transcript, and that is not a new one.
  const scroll = useStickToEnd(chat.messages.length, answer && {
    id: answer.mark, node: () => document.getElementById(NEW_ID) ?? answerRow(answer.id), fresh,
  });
  useEffect(() => {
    for (const [id, s] of Object.entries(chat.streaming)) {
      if (!s.text) continue;
      if (scroll.atBottom && onScreen()) watched.current.add(id);
      else watched.current.delete(id);
    }
  }, [chat.streaming, scroll.atBottom]);
  useEffect(() => {
    if (!mark || !scroll.atBottom) return;
    const t = setTimeout(() => { if (onScreen()) saveAnswerRead(chatId, mark); }, READ_AFTER_MS);
    return () => clearTimeout(t);
  }, [chatId, mark, scroll.atBottom]);
  return { scroll, standing: scroll.reading && !scroll.atBottom && scroll.unseen === 0, newAt: news.current.id, answer: { mark: mark ?? null, unread: fresh } };
}

/** The thin line before what he has not read yet. Its row has no id: it moves, so his reading place (chat.place.ts) must not hang on it. */
export const NewLine = () => (
  <li>
    <div id={NEW_ID} className="flex items-center gap-3 text-xs font-medium text-tone-info-fg">
      <span aria-hidden className="h-px flex-1 bg-tone-info-border" />New<span aria-hidden className="h-px flex-1 bg-tone-info-border" />
    </div>
  </li>
);

/** "Jump to end", while the view stands at the first line of a new long answer. */
export const JumpToEnd = ({ onJump }: { onJump: () => void }) => (
  <button type="button" onClick={onJump} title="Jump to end (End)"
    className="absolute right-4 bottom-3 inline-flex h-9 items-center gap-1.5 rounded-full border bg-background px-3 text-sm shadow-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
    <ArrowDown aria-hidden className="size-4" />Jump to end
  </button>
);
