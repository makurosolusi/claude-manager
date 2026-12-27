import { useState } from "react";
import { ArrowRight, Ban, Check, Gavel, Hourglass, ListChecks, MessageSquare, type LucideIcon } from "lucide-react";
import type { Journey } from "../../board/journey.types.ts";
import type { RequestDetail, RequestRow } from "../../tasks/requests.types.ts";
import type { TimelineState } from "../../tasks/timeline.types.ts";
import { Pager, useCardPager } from "@/components/pager.tsx";
import { ProofSection } from "@/components/proof.section.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SaidWords } from "@/components/requests.said.tsx";
import { JourneyDetails } from "@/components/workspace.journey.details.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtTime } from "@/lib/format.ts";
import { readDetail } from "@/lib/requests.store.ts";
import { decisionText, REQUEST_WORDS, resultText } from "@/lib/requests.words.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** Text compared for saying the same thing: spacing and a closing dot aside. */
const plain = (t: string) => t.replace(/\s+/g, " ").trim().replace(/\.$/, "");

/** The journey without what the row and "You asked" already say: its title (in the steps and the history too), his words and their time. */
export const bare = (j: Journey): Journey => ({
  ...j, title: "", asked: "", askedAt: 0, cost: undefined,
  steps: j.steps.map((s) => (s.title === j.title ? { ...s, title: "" } : s)),
  events: j.events.map((e) => (e.say?.what === j.title ? { ...e, say: { ...e.say, what: "" } } : e)),
});

/** His messages with their time; a single one that is the title word for word shows its time only. */
export function Asked({ messages, title, hidePaths }: { messages: RequestDetail["messages"]; title: string; hidePaths: boolean | undefined }) {
  const { visible, pager } = useCardPager(messages);
  if (messages.length === 0) return null;
  const t = REQUEST_WORDS();
  const same = messages.length === 1 && plain(messages[0]!.text) === plain(title);
  return (
    <section aria-label={t.asked} className="flex flex-col gap-1.5 px-3 pt-3">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><MessageSquare aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.asked}</h4>
      <ul className="flex flex-col gap-1.5">
        {visible.map((m, i) => (
          <li key={`${m.at}:${i}`} className="min-w-0 text-sm break-words whitespace-pre-wrap">
            <SaidWords message={m} hidePaths={hidePaths} text={!same} />{" "}
            <time dateTime={new Date(m.at).toISOString()} className="text-xs text-muted-foreground">{fmtTime(m.at)}</time>
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.asked} />
    </section>
  );
}

type Wishes = NonNullable<RequestDetail["wishes"]>;
/** The row's icons and tones for the same states (requests.row.tsx SENTENCE); "moved" has none there. */
const WISH_LOOK: Record<Wishes[number]["state"], [ToneKey, LucideIcon]> = {
  open: ["neutral", Hourglass], done: ["success", Check], dropped: ["neutral", Ban], moved: ["neutral", ArrowRight],
};
/** Text compared for saying the same thing, case and end punctuation aside. */
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().replace(/[\s.!?…]+$/, "").toLowerCase() === b.replace(/\s+/g, " ").trim().replace(/[\s.!?…]+$/, "").toLowerCase();

/** What he wants from it, one line each; a single one that only says the title again is left out. */
export function WishList({ wishes, title, hidePaths }: { wishes: Wishes; title: string; hidePaths: boolean | undefined }) {
  const t = REQUEST_WORDS();
  const { visible, pager } = useCardPager(wishes);
  if (wishes.length === 0 || (wishes.length === 1 && same(wishes[0]!.text, title))) return null;
  return (
    <section aria-label={t.wishes} className="flex flex-col gap-1.5 px-3 pt-3">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><ListChecks aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.wishes}</h4>
      <ul className="flex flex-col gap-1.5">
        {visible.map((w) => {
          const [tone, Icon] = WISH_LOOK[w.state];
          return (
            <li key={w.n} className="flex min-w-0 items-start gap-1.5 text-sm">
              <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", TONE_CLASSES[tone].text)} />
              <span className="sr-only">{t.wish[w.state]}: </span>
              <div className="min-w-0 flex-1 break-words">
                <p className={cn(w.state === "dropped" && "text-muted-foreground")}>{taskText(w.text, hidePaths)}</p>
                {w.note && <p className="text-xs text-muted-foreground">{taskText(w.note, hidePaths)}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      <Pager {...pager} label={t.wishes} />
    </section>
  );
}

/** What he and the manager decided, oldest first. */
export function Decisions({ decisions }: { decisions: NonNullable<RequestDetail["decisions"]> }) {
  const t = REQUEST_WORDS();
  const { visible, pager } = useCardPager(decisions);
  return (
    <section aria-label={t.decisions} className="flex flex-col gap-1.5 px-3 pt-3">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Gavel aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.decisions}</h4>
      <ul className="flex flex-col gap-1.5">
        {visible.map((d, i) => (
          <li key={`${d.at}:${i}`} className="min-w-0 text-sm break-words">
            {decisionText(d)}{" "}
            <time dateTime={new Date(d.at).toISOString()} className="text-xs text-muted-foreground">{fmtTime(d.at)}</time>
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.decisions} />
    </section>
  );
}

/** What the details read of a row without the rename; a timeline row has this and no more. */
type ShownRow = Pick<RequestRow, "id" | "title"> & { state: TimelineState } & Partial<Pick<RequestRow, "updatedAt" | "result" | "unverified" | "checked">>;

/** A request's story, in its window or under a timeline row: loading, the error with Retry, or his messages, the steps and the journey. */
export function RequestDetails({ row, hidePaths, now }: { row: ShownRow; hidePaths: boolean | undefined; now: number }) {
  const [allEvents, setAllEvents] = useState(false);
  const read = useDockRead(() => readDetail(row.id!), { on: true, ms: 0, key: String(row.id), stamp: `${row.updatedAt}:${row.state}`, name: "card:request.detail" });
  const t = REQUEST_WORDS();
  const d = read.data;
  const result = row.state === "unknown" ? null : resultText({ state: row.state, unverified: !!row.unverified, checked: !!row.checked }, d?.result ?? row.result);
  if (!d) {
    const waiting = read.fail ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-3 text-xs text-tone-danger-fg">
        <span>{t.detailFailed}</span>
        <Button type="button" size="xs" variant="outline" className="max-sm:h-11" onClick={() => void read.reload()}>{t.retry}</Button>
      </div>
    ) : <p role="status" className="px-3 py-3 text-xs text-muted-foreground">{t.loading}</p>;
    return waiting;
  }
  return (
    <>
      <Asked messages={d.messages} title={row.title} hidePaths={hidePaths} />
      {d.wishes && <WishList wishes={d.wishes} title={row.title} hidePaths={hidePaths} />}
      <ProofSection key={row.id} proofs={d.proofs} finished={d.row?.status === "done" || d.row?.status === "review"} hidePaths={hidePaths} className="px-3 pt-3" />
      {result && <p className="px-3 pt-3 text-sm break-words whitespace-pre-wrap">{t.resultLine(taskText(result, hidePaths))}</p>}
      {d.decisions && <Decisions decisions={d.decisions} />}
      <JourneyDetails j={bare(d.journey)} name={undefined} hidePaths={hidePaths} now={now} ask={null} allEvents={allEvents} onToggleAll={() => setAllEvents((a) => !a)} />
    </>
  );
}
