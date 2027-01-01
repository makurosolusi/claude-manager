import type { ReactNode } from "react";
import { CircleHelp, CornerUpLeft } from "lucide-react";
import { TAP } from "@/components/card.actions.tsx";
import { TopicOpen } from "@/components/topic.tag.tsx";
import type { TextTopic } from "@/lib/answer.topic.ts";
import { askLocate } from "@/lib/chat.locate.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    none: "Topic not named", why: "The manager did not say which request this is about.",
    answering: (start: string) => `Answering: ${start}`, earlier: "Answering an earlier message of yours",
  },
  {
    none: "Topik belum disebut", why: "Manager tidak menyebut ini tentang permintaan yang mana.",
    answering: (start) => `Menjawab: ${start}`, earlier: "Menjawab pesan Anda sebelumnya",
  },
);

/** "Answering: <its first words>"; for a message whose words are not loaded, that it is an earlier one. */
export const answeringWords = (start: string): string => (start ? SAY().answering(start) : SAY().earlier);

function What({ about, hidePaths }: { about: TextTopic; hidePaths: boolean | undefined }) {
  if (about.kind === "request") return <TopicOpen topic={about.topic} hidePaths={hidePaths} />;
  if (about.kind === "message") {
    const text = answeringWords(about.start);
    return (
      <button type="button" data-jump={about.uuid} title={text} onClick={() => askLocate({ kind: "msg", id: about.uuid, words: "" })} className={cn("group/open flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm focus-ring", TAP)}>
        <CornerUpLeft aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate group-hover/open:underline">{text}</span>
      </button>
    );
  }
  // The newest text of a running turn: its calls may still say it. Its line keeps its height.
  if (about.pending) return null;
  return <span title={SAY().why} className="flex min-w-0 items-center gap-1.5"><CircleHelp aria-hidden className="size-3 shrink-0" /><span className="min-w-0 truncate">{SAY().none}</span></span>;
}

/** The line on top of a bubble: what it is about, which a click opens, and its time (`right`), which never wraps. Not part of what he selects and copies. */
export const TopicLine = ({ about, hidePaths, right, className }: { about: TextTopic; hidePaths: boolean | undefined; right?: ReactNode; className?: string }) => (
  <div data-topic={about.topic?.id} data-topic-line={about.kind} className={cn("flex min-h-5 min-w-0 items-center gap-3 text-xs text-muted-foreground select-none", className)}>
    <div className="flex min-w-0 flex-1"><What about={about} hidePaths={hidePaths} /></div>
    {right && <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">{right}</div>}
  </div>
);
