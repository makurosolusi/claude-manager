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
import { lazyPage } from "@/lib/lazy.page.tsx";
import { cardLines } from "@/lib/request.card.ts";
import { shownRow, useRequestStates } from "@/lib/request.state.ts";
import { mainAction } from "@/lib/requests.smart.ts";
import { taskText } from "@/lib/workspace.team.ts";

// A report cut into one block per request (T-1850). Blocks, their heads and the panel differ by tone only.

/** Headings the writer put inside a block stay under the request's name in size. */
const BLOCK_HEADINGS = "[&_:is(h1,h2,h3)]:text-[15px] [&_:is(h1,h2,h3)]:font-semibold [&>div>:first-child]:mt-0";
/** Headings of a report outside its blocks. */
export const REPORT_HEADINGS = "[&_:is(h1,h2,h3)]:text-base";

function CardState({ card, unreadSince, hidePaths }: { card: RequestCard; unreadSince: number | undefined; hidePaths: boolean | undefined }) {
  const lines = cardLines(card, { now: useNow(), unreadSince, hidePaths });
  return (
    <span className="order-last col-span-full mt-1 flex min-w-0 items-center gap-1.5 text-xs font-medium select-none @[26rem]:mt-0 @[26rem]:ml-auto">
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
  return card ? <CardState card={{ ...card, row: shownRow(card, states!.said?.get(id))! }} unreadSince={states!.unreadSince} hidePaths={hidePaths} /> : null;
}

/** The foot's own band, set apart by tone only. */
const ANSWER = "@container min-w-0 rounded-b-lg bg-report-head px-3 py-2";
const ReportAnswer = lazyPage("ReportAnswer", () => import("@/components/report.answer.tsx").then((m) => m.ReportAnswer), {
  quiet: true,
  // The room of one line of buttons where they will come, so the block does not jump when the code arrives.
  fallback: ({ row, frame }, problem) => (mainAction(row, Date.now()) !== "accept" ? <></> : <div className={frame}>{problem ?? <div className="max-sm:py-2.5 pointer-coarse:py-2.5"><div className="h-6" /></div>}</div>),
});

/** His answer to a result that waits for him. Mounted while there is a row, so an open form outlives a change of its state. */
function Answer({ topic, hidePaths }: { topic: Topic; hidePaths: boolean | undefined }) {
  const states = useRequestStates();
  if (!states?.project) return null;
  const said = states.said?.get(topic.id);
  const row = shownRow(states.cards.find((c) => c.row.key === `T:${topic.id}`), said) ?? said?.over;
  if (!row) return null;
  return <ReportAnswer id={topic.id} name={taskText(topic.name, hidePaths)} row={row} frame={ANSWER} states={{ ...states, project: states.project }} />;
}

/**
 * The blocks of a report, what stands outside them, and the technical line at its foot. `reply`: the button of one block.
 * `newest`: the requests no later report has; only these are answered here.
 */
export function ReportBlocks({ parts, hidePaths, reply, newest }: { parts: readonly TopicPart[]; hidePaths: boolean | undefined; reply?: (topic: Topic, text: string) => ReactNode; newest?: readonly number[] }) {
  const { blocks, foot } = reportBlocks(parts);
  // Previous and Next in a request's window walk the requests of this report.
  const walk = blocks.flatMap((b) => (b.topic ? [b.topic] : []));
  return (
    <div className="flex min-w-0 flex-col gap-3 p-3">
      {blocks.map(({ topic, text, full }, i) => topic ? (
        <section key={i} data-topic={topic.id} aria-label={taskText(topic.name, hidePaths)} className="@container min-w-0 rounded-lg bg-report-block">
          {/* Reply stands on the head at all times, quiet; with a mouse it is not hidden as under a reply. */}
          {/* A grid: Reply stays on the first row. In a narrow block the title's line, then the state, take the full width under the name. */}
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center rounded-t-lg bg-report-head px-3 py-2 last:rounded-b-lg [&_[data-reply-button]]:opacity-100!">
            <div className="contents min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @[26rem]:flex">
              <h3 className="flex min-w-0 text-[15px] font-semibold"><TopicOpen topic={topic} hidePaths={hidePaths} walk={walk} wrap /></h3>
              <RequestState id={topic.id} hidePaths={hidePaths} />
            </div>
            {full && reply && <span className="col-start-2 row-start-1 ml-2 flex flex-none *:my-0!">{reply(topic, full)}</span>}
            {topic.title && <p title={taskText(topic.title, hidePaths)} className="col-span-full @[26rem]:col-end-2 mt-1 line-clamp-2 min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{taskText(topic.title, hidePaths)}</p>}
          </div>
          {text && <div className={cn("min-w-0 px-3 py-3", BLOCK_HEADINGS)}><Prose text={text} /></div>}
          {/* A request the report comes back to is answered once, under its last block. */}
          {newest?.includes(topic.id) && blocks.findLastIndex((b) => b.topic?.id === topic.id) === i && <Answer topic={topic} hidePaths={hidePaths} />}
        </section>
      ) : <div key={i} className={cn("min-w-0 px-1", REPORT_HEADINGS)}><Prose text={text} /></div>)}
      {foot && <div className="min-w-0 px-1 text-muted-foreground [&>div]:text-xs [&>div]:leading-5"><Prose text={foot} quiet noPreviews /></div>}
    </div>
  );
}
