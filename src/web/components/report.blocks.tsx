import type { ReactNode } from "react";
import type { Topic } from "../../board/board.types.ts";
import type { RequestCard } from "../../board/request.card.types.ts";
import { StateBadge } from "@/components/state.badge.tsx";
import { TopicOpen } from "@/components/topic.tag.tsx";
import { Prose } from "@/components/workspace.message.tsx";
import { reportBlocks, type TopicPart } from "@/lib/answer.topic.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useNow } from "@/lib/now.ts";
import { cardLines } from "@/lib/request.card.ts";
import { useRequestStates } from "@/lib/request.state.ts";
import { taskText } from "@/lib/workspace.team.ts";

// A report cut into one block per request (T-1850). Blocks, their heads and the panel differ by tone only.

/** Headings the writer put inside a block stay under the request's name in size. */
const BLOCK_HEADINGS = "[&_:is(h1,h2,h3)]:text-[15px] [&_:is(h1,h2,h3)]:font-semibold [&>div>:first-child]:mt-0";
/** Headings of a report outside its blocks. */
export const REPORT_HEADINGS = "[&_:is(h1,h2,h3)]:text-base";

function CardState({ card, unreadSince, hidePaths }: { card: RequestCard; unreadSince: number | undefined; hidePaths: boolean | undefined }) {
  const lines = cardLines(card, { now: useNow(), unreadSince, hidePaths });
  return (
    <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs font-medium select-none">
      <StateBadge tone={lines.tone} Icon={lines.Icon} motion={lines.motion} size="sm" />
      {/* An old read of an open request has no state: the card's own line says when it was read. */}
      <span className={cn("min-w-0 break-words", TONE_CLASSES[lines.tone].text)}>{lines.state ?? lines.body}</span>
    </span>
  );
}

/** How the request stands now; nothing for one without a live card. */
function RequestState({ id, hidePaths }: { id: number; hidePaths: boolean | undefined }) {
  const states = useRequestStates();
  const card = states?.cards.find((c) => c.row.key === `T:${id}`);
  return card ? <CardState card={card} unreadSince={states!.unreadSince} hidePaths={hidePaths} /> : null;
}

/** The blocks of a report, what stands outside them, and the technical line at its foot. `reply`: the button of one block. */
export function ReportBlocks({ parts, hidePaths, reply }: { parts: readonly TopicPart[]; hidePaths: boolean | undefined; reply?: (topic: Topic, text: string) => ReactNode }) {
  const { blocks, foot } = reportBlocks(parts);
  // Previous and Next in a request's window walk the requests of this report.
  const walk = blocks.flatMap((b) => (b.topic ? [b.topic] : []));
  return (
    <div className="flex min-w-0 flex-col gap-3 p-3">
      {blocks.map(({ topic, text, full }, i) => topic ? (
        <section key={i} data-topic={topic.id} aria-label={taskText(topic.name, hidePaths)} className="min-w-0 rounded-lg bg-report-block">
          {/* Reply stands on the head at all times, quiet; with a mouse it is not hidden as under a reply. */}
          <div className="flex min-w-0 items-center gap-2 rounded-t-lg bg-report-head px-3 py-2 last:rounded-b-lg [&_[data-reply-button]]:opacity-100!">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="flex min-w-0 text-[15px] font-semibold"><TopicOpen topic={topic} hidePaths={hidePaths} walk={walk} wrap /></h3>
              <RequestState id={topic.id} hidePaths={hidePaths} />
            </div>
            {full && reply && <span className="flex flex-none *:my-0!">{reply(topic, full)}</span>}
          </div>
          {text && <div className={cn("min-w-0 px-3 py-3", BLOCK_HEADINGS)}><Prose text={text} /></div>}
        </section>
      ) : <div key={i} className={cn("min-w-0 px-1", REPORT_HEADINGS)}><Prose text={text} /></div>)}
      {foot && <div className="min-w-0 px-1 text-muted-foreground [&>div]:text-xs [&>div]:leading-5"><Prose text={foot} quiet noPreviews /></div>}
    </div>
  );
}
