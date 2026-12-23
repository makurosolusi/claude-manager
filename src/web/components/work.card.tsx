import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react";
import { CARD_NEXT_MAX, type Card } from "../../board/board.types.ts";
import { FoldLine } from "@/components/answer.parts.tsx";
import { DebtBlock, humanLine, OpenParts, waitingForTeam } from "@/components/work.card.debt.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";

/** Headline and tone of a card state: green "Done", amber "Done, N question(s) for you", neutral "Still open: N" (N = what is left to do; 0 says just "Still open"). */
export function cardLabel(state: Card["state"], debt: number, open: number): { title: string; tone: ToneKey } {
  if (state === "done") return { title: "Done", tone: "success" };
  if (state === "done-debt") return { title: `Done, ${debt} ${debt === 1 ? "question" : "questions"} for you`, tone: "warning" };
  return { title: open ? `Still open: ${open}` : "Still open", tone: "neutral" };
}

const ICON = { done: CircleCheck, "done-debt": CircleAlert, open: CircleDashed } as const;
const lines = (items: readonly string[]) => items.map(humanLine).filter((t): t is string => !!t);

function List({ label, items, more }: { label: string; items: readonly string[]; more?: number }) {
  const tasksLink = useTasksLink(); // the Tasks tab where "Show more" leads, keeping the open chat so Back returns to it
  return items.length > 0 && (
    <div className="flex flex-col gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-1">
        <ul className="list-disc pl-4 text-sm">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
        {!!more && <a href={tasksLink()} className={cn("w-fit rounded-sm text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline motion-safe:transition-colors", FOCUS)}>Show more ({more})</a>}
      </dd>
    </div>
  );
}

interface Props {
  card: Card;
  className?: string;
  /** The turn summary ("3 bots · 4m 12s"), shown as Done when the card lists no finished work. */
  summary?: string;
  /** Fills the composer ("Verify now"); never sends. */
  onAsk?: (text: string) => void;
  /** Under an answer: one line that a click opens. */
  fold?: boolean;
}

/** The closing card under the last finished reply: what got done, the debt left (in plain words), and the next 3 tasks. */
export function WorkCard({ card, className, summary, onAsk, fold }: Props) {
  const queue = waitingForTeam(card);
  const title = card.state === "open" && queue ? `${queue} waiting for the team` : cardLabel(card.state, card.debt.length, card.open).title;
  // Amber is for unverified chips only: the frame is green when all is done, neutral otherwise.
  const tone: ToneKey = card.state === "done" ? "success" : "neutral";
  const Icon = ICON[card.state];
  const done = lines(card.done);
  const next = lines(card.next);
  const more = (card.nextMore ?? 0) + Math.max(0, next.length - CARD_NEXT_MAX);
  const body = (
    <>
      <dl className="flex flex-col gap-3 text-foreground">
        <List label="Done" items={done.length ? done : summary ? [summary] : []} />
        <DebtBlock debt={card.debt} at={card.at} onAsk={onAsk} />
        {!queue && <List label="Next" items={next.slice(0, CARD_NEXT_MAX)} more={more} />}
      </dl>
      {queue > 0 && <OpenParts openBy={card.openBy!} />}
    </>
  );
  if (fold) {
    return (
      <FoldLine label="Closing card" line={<><Icon aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES[tone].text)} />{title}</>}>
        <div data-state={card.state} className={cn("flex flex-col gap-2 rounded-md border px-3 py-2 text-sm",TONE_CLASSES[tone].badge, className)}>{body}</div>
      </FoldLine>
    );
  }
  return (
    <section aria-label="Closing card" data-state={card.state} className={cn("flex flex-col gap-2 rounded-md border px-3 py-2 text-sm", TONE_CLASSES[tone].badge, className)}>
      <h4 className="flex items-center gap-2 font-medium"><Icon aria-hidden className="size-4 shrink-0" />{title}</h4>
      {body}
    </section>
  );
}
