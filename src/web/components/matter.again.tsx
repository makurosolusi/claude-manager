import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, MessagesSquare } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { replyTaskName } from "@/components/reply.task.tsx";
import { topicOfStep } from "@/components/topic.tag.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { startMatter, toggle } from "@/lib/chat.matter.ts";
import { gist, type PendingRef } from "@/lib/chat.reply.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { setFocusPick } from "@/lib/companion.focus.ts";
import { FULL_PICTURE_SELECTOR } from "@/lib/layers.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { words } from "../../lang/lang.ts";
import { piecesOf, type Piece } from "../../tasks/matter.line.ts";
import type { Reply, ReplyRef } from "../../tasks/reply.line.ts";

// "Discussing again": the button on a message, the strip over the message box, and the line on the sent bubble.

const SAY = words(
  {
    again: "Discuss again", againAbout: (start: string) => `Discuss again: ${start}`, strip: "Discussing again",
    reading: "Reading the whole matter…", failed: "Could not read the rest; only this message goes along",
    order: "your order", followUps: (n: number) => (n === 1 ? "1 follow-up" : `${n} follow-ups`), yours: (n: number) => (n === 1 ? "your message" : `${n} messages of yours`),
    lastAnswer: "last answer", answers: (n: number) => `${n} answers`, messages: (n: number) => (n === 1 ? "1 message" : `${n} messages`),
  },
  {
    again: "Bahas ulang", againAbout: (start) => `Bahas ulang: ${start}`, strip: "Membahas ulang",
    reading: "Membaca seluruh pembahasan…", failed: "Sisanya tidak terbaca; hanya pesan ini yang ikut",
    order: "perintah Anda", followUps: (n) => `${n} susulan`, yours: (n) => (n === 1 ? "pesan Anda" : `${n} pesan Anda`),
    lastAnswer: "jawaban terakhir", answers: (n) => `${n} jawaban`, messages: (n) => `${n} pesan`,
  },
);

/** Enough of a message to know a matter by. */
const NAMED_CHARS = 60;

const MatterList = lazyPage("MatterList", () => import("@/components/matter.list.tsx").then((m) => m.MatterList));

/** Makes the matter around `to` pending. `topic`: the task the message is about. */
export function AgainButton({ chat, to, topic, className, focus }: { chat: string; to: ReplyRef; topic?: Topic; className: string; focus: () => void }) {
  const t = SAY();
  const start = gist(to.part ?? to.text).slice(0, NAMED_CHARS);
  const pick = () => {
    void startMatter(chat, { ...to, ...(topic && { task: topic.id }) }, { message: to.id, task: topic?.id });
    setFocusPick(null); // or what he points at would say it a second time
    focus();
  };
  return (
    <Tooltip side="bottom" content={t.again} className="flex-none">
      <button type="button" data-reply-button="again" onClick={pick} aria-label={start ? t.againAbout(start) : t.again} className={className}>
        <MessagesSquare aria-hidden className="size-4" />
      </button>
    </Tooltip>
  );
}

/** The button on a row of My requests and in its window, styled like Ask beside it; `name` is the request's. */
export function AgainAction({ name, className, onClick }: { name: string; className: string; onClick: (e: MouseEvent) => void }) {
  const t = SAY();
  return (
    <Button type="button" size="xs" variant="ghost" className={className} aria-label={t.againAbout(name)} title={t.again} onClick={onClick}>
      <MessagesSquare aria-hidden />{t.again}
    </Button>
  );
}

/** A talk is known by the first words in it, the same in the strip and on the sent line; CSS cuts them. */
const talkName = (pieces: readonly Piece[]): string => gist(pieces.find((p) => p.text.trim())?.text ?? "");

/** "your order, 2 follow-ups, last answer" */
function summaryOf(pieces: readonly Piece[]): string {
  const t = SAY();
  const count = (kind: Piece["kind"]) => pieces.filter((p) => p.kind === kind).length;
  const order = count("order"), said = count("said"), answers = count("answer");
  return [
    order > 0 && t.order,
    said > 0 && (order ? t.followUps(said) : t.yours(said)),
    answers > 0 && (answers === 1 ? t.lastAnswer : t.answers(answers)),
  ].filter(Boolean).join(", ");
}

/** The strip while a matter is pending; `close` is the strip's cross. */
export function MatterStrip({ chat, pending, topics, onKeyDown, close }: { chat: string; pending: PendingRef; topics?: readonly Topic[]; onKeyDown: (e: KeyboardEvent) => void; close: ReactNode }) {
  const t = SAY();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { task, matter } = pending;
  const ready = typeof matter === "object" ? matter : null;
  const topic = task === undefined ? undefined : topicOfStep(topics, String(task));
  // The topic first: it is all the sent line knows of a request, so the name does not change on sending.
  const name = topic ? replyTaskName(topic.id, topic) : ready?.name ? taskText(ready.name, undefined) : ready?.task === null ? talkName(ready.pieces) : gist(pending.part ?? pending.text);
  const listed = !!ready && open;
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!listed) return;
    // The picture viewer opened from the list is outside the strip on the page; a press there is not a press away.
    const away = (e: PointerEvent) => {
      const at = e.target as Element;
      if (!box.current?.contains(at) && !at.closest?.(FULL_PICTURE_SELECTOR)) setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [listed]);
  const closeList = () => {
    setOpen(false);
    opener.current?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    // Why the check: the picture viewer is a portal on the page, yet React hands its keys up to the strip; its Esc closes only it.
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (!listed || e.key !== "Escape") return onKeyDown(e);
    e.preventDefault();
    e.stopPropagation();
    closeList();
  };
  return (
    <div ref={box} role="group" aria-label={`${t.strip} ${name}`} onKeyDown={onKey} className="relative mb-1.5 flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1">
        <button ref={opener} type="button" aria-expanded={ready ? open : undefined} aria-controls={ready && open ? listId : undefined} aria-disabled={!ready} onClick={() => ready && setOpen(!open)}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md bg-foreground/[0.04] px-2.5 py-1 text-left text-sm text-muted-foreground focus-ring max-sm:min-h-11 [@media(hover:none)]:min-h-11 ${ready ? "cursor-pointer hover:text-foreground" : "cursor-default"}`}>
          <MessagesSquare aria-hidden className="size-4 flex-none" />
          <span className="min-w-0 flex-1">
            <span className="block truncate"><span className="font-medium text-foreground">{t.strip}:</span> {name}</span>
            <span role="status" className="block min-w-0 break-words text-xs">
              {matter === "reading" && <><ActMark act="read" size={12} className="mr-1 align-middle" />{t.reading}</>}
              {matter === "failed" && t.failed}
              {ready && summaryOf(ready.pieces.filter((p) => !ready.out.includes(p.id)))}
            </span>
          </span>
          {ready && <ChevronDown aria-hidden className={`size-4 flex-none ${open ? "rotate-180" : ""}`} />}
        </button>
        {close}
      </div>
      {listed && <MatterList id={listId} pieces={ready.pieces} left={ready.left} out={ready.out} onToggle={(id) => toggle(chat, id)} floating onJump={closeList} />}
    </div>
  );
}

/** The quiet line over his words in a sent message; a press opens what went along. */
export function SentMatter({ reply, topic }: { reply: Reply; topic?: Topic }) {
  const t = SAY();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const pieces = piecesOf(reply.quote);
  const name = topic ? replyTaskName(topic.id, topic) : talkName(pieces);
  return (
    <span data-reply-to={reply.id} className="mb-1.5 flex min-w-0 flex-col gap-1 text-left">
      <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md bg-foreground/[0.04] px-2.5 py-1 text-left text-xs text-muted-foreground hover:text-foreground focus-ring max-sm:min-h-11 [@media(hover:none)]:min-h-11">
        <MessagesSquare aria-hidden className="size-3.5 flex-none" />
        <span className="min-w-0 truncate">{t.strip}{name && `: ${name}`}</span>
        <span className="flex-none">· {t.messages(pieces.length)}</span>
        <ChevronDown aria-hidden className={`size-3.5 flex-none ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <MatterList id={listId} pieces={pieces} left={reply.matter?.left ?? 0} />}
    </span>
  );
}
