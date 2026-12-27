// Which message an answer is for, and whether a message of his was answered (docs/plans/chat-reply.md, stage 2). One click jumps
// between the two. A message without link data gets nothing: no word is ever claimed that the host did not record.
import type { ReactNode } from "react";
import { onlyMarks, withoutMarks } from "../../attachments/picture.marks.ts";
import type { MessageFate } from "../../board/journey.types.ts";
import type { RowLink } from "../../host/turn.links.ts";
import type { TopicMark } from "../../managers/topic.mark.ts";
import { askLocate } from "@/lib/chat.locate.ts";
import { gist } from "@/lib/chat.reply.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    replied: "Replied", read: "Read while it was working", unanswered: "No reply yet",
    answering: (start: string) => `Answering: ${start}`, earlier: "Answering an earlier message of yours", about: (start: string) => `About your request: ${start}`,
  },
  {
    replied: "Sudah dibalas", read: "Dibaca saat sedang bekerja", unanswered: "Belum dibalas",
    answering: (start) => `Menjawab: ${start}`, earlier: "Menjawab pesan Anda sebelumnya", about: (start) => `Tentang permintaan Anda: ${start}`,
  },
);

/** Enough of his message to know it by. */
const START_CHARS = 60;

const LINE = "min-w-0 truncate text-xs text-muted-foreground";

function Jump({ to, children }: { to: string; children: string }) {
  return (
    <button type="button" data-jump={to} onClick={() => askLocate({ kind: "msg", id: to, words: "" })} className={`${LINE} max-w-full rounded-sm text-left underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:-outline-offset-2 [@media(hover:none)]:min-h-11`}>
      {children}
    </button>
  );
}

/** Under a message of his; null when nothing is known of it. */
export function sentLine(link: RowLink | undefined): ReactNode {
  if (!link || link.state === "app") return null;
  const t = SAY();
  if (link.state === "replied") return <Jump to={link.reply}>{t.replied}</Jump>;
  return <span className={LINE}>{t[link.state]}</span>;
}

/** What an answer says it is for: the messages it answers, or, on a turn the app began, the request its task note names. */
export function answersTo(m: { answers?: readonly string[]; link?: RowLink; marks?: readonly TopicMark[] }, fates: readonly MessageFate[]): { uuid: string; about: boolean }[] {
  if (m.answers?.length) return m.answers.map((uuid) => ({ uuid, about: false }));
  if (m.link?.state !== "app") return [];
  const filed = (m.marks ?? []).flatMap((mark) => fates.find((f) => f.task === mark.id)?.uuid ?? []);
  return [...new Set(filed)].map((uuid) => ({ uuid, about: true }));
}

/** Over an answer's Reply button; null when it is for nothing. `text`: his message's words, undefined when it is not loaded. */
export function answerLine(to: readonly { uuid: string; about: boolean }[], text: (uuid: string) => string | undefined): ReactNode {
  if (!to.length) return null;
  const t = SAY();
  return (
    <span className="flex min-w-0 flex-col items-start">
      {to.map(({ uuid, about }) => {
        const said = text(uuid) ?? "";
        // Picture marks say nothing beside his words; alone they are all there is to know it by.
        const start = gist(onlyMarks(said) ? said.replace(/[[\]]/g, "") : withoutMarks(said)).slice(0, START_CHARS);
        if (about && !start) return null;
        return <Jump key={uuid} to={uuid}>{about ? t.about(start) : start ? t.answering(start) : t.earlier}</Jump>;
      })}
    </span>
  );
}
