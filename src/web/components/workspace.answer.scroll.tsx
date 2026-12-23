import { useEffect, useMemo, useRef } from "react";
import { ArrowDown } from "lucide-react";
import { messageAnchor } from "@/components/approval.parts.tsx";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { answerFor, READ_AFTER_MS, readAnswer, saveAnswerRead } from "@/lib/chat.read.ts";
import type { ChatState } from "@/lib/managers.model.ts";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";

const onScreen = () => document.visibilityState === "visible";

/** The row of answer `id`: by its anchor, else (the transcript's rows have none) the last message row of the conversation. */
const answerRow = (id: string): HTMLElement | null =>
  document.getElementById(messageAnchor(id)) ?? [...document.querySelectorAll<HTMLElement>('[data-select-source="chat"] > li[class~="group/reply"]')].at(-1) ?? null;

/**
 * The chat's scroll: pinned to the end as he follows, but an answer he did not watch being written and has not read to its end
 * (this chat's last read answer is remembered) stands at its first line. `standing`: it does so now, with nothing newer under it.
 */
export function useAnswerScroll(chatId: string, chat: ChatState, earlier: readonly UiMessage[]) {
  /** Answers he saw being written, at the end of a page he was on. */
  const watched = useRef(new Set<string>());
  const answer = useMemo(() => answerFor(chat.messages, earlier, chat.turn === "running"), [chat.messages, earlier, chat.turn]);
  const mark = answer?.mark;
  // Known by its text, not its id: a chat that goes to sleep shows the same answer from the transcript, and that is not a new one.
  const scroll = useStickToEnd(chat.messages.length, answer && {
    id: answer.mark, node: () => answerRow(answer.id), fresh: () => !watched.current.has(answer.id) && readAnswer(chatId) !== answer.mark,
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
  const unread = () => !!answer && !watched.current.has(answer.id) && readAnswer(chatId) !== answer.mark;
  return { scroll, standing: scroll.reading && !scroll.atBottom && scroll.unseen === 0, answer: { mark: mark ?? null, unread } };
}

/** "Jump to end", while the view stands at the first line of a new long answer. */
export const JumpToEnd = ({ onJump }: { onJump: () => void }) => (
  <button type="button" onClick={onJump} title="Jump to end (End)"
    className="absolute right-4 bottom-3 inline-flex h-9 items-center gap-1.5 rounded-full border bg-background px-3 text-sm shadow-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
    <ArrowDown aria-hidden className="size-4" />Jump to end
  </button>
);
