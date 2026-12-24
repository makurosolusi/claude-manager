import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight, ChevronsUpDown, Circle, CircleCheck, CirclePause, Minus, ScanSearch, type LucideIcon } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import type { Journey, JourneyStepState } from "../../board/journey.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { TOPIC_COLOR, TopicTag } from "@/components/topic.tag.tsx";
import { JourneyTimeline } from "@/components/workspace.journey.timeline.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Act } from "@/lib/act.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { requestCostText } from "@/lib/message.fate.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { toggleTopic, useTopicFocus } from "@/lib/topic.focus.ts";
import { JOURNEY_TONE, journeyWord, orderJourneys, progressOf, readFolded, rowName, saveFolded, stepsText, stepWord, timeText } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    region: "Your request", cost: "Estimated from token prices, helpers included. Not your bill.",
    asked: "You asked:", waiting: "Waiting on you", answer: "Answer below", steps: "Steps", more: "More below",
    details: (name: string) => `Details of ${name}`, moreRows: (n: number) => `${n} more`, fewer: "Show fewer",
    minimise: "Minimise to one line", expand: "Show the running requests",
    ask: "Ask", askAbout: (name: string) => `Ask about: ${name}`,
  },
  {
    region: "Permintaan Anda", cost: "Perkiraan dari harga token, termasuk pembantu. Bukan tagihan Anda.",
    asked: "Anda meminta:", waiting: "Menunggu Anda", answer: "Jawab di bawah", steps: "Langkah", more: "Masih ada di bawah",
    details: (name) => `Rincian ${name}`, moreRows: (n) => `${n} lagi`, fewer: "Tampilkan lebih sedikit",
    minimise: "Kecilkan jadi satu baris", expand: "Tampilkan lagi permintaan yang berjalan",
    ask: "Tanya", askAbout: (name) => `Tanya tentang: ${name}`,
  },
);

/** The picture per step state: an activity's own, else an icon; the word beside it carries the meaning. */
const STEP: Record<JourneyStepState, { act: Act } | { icon: LucideIcon; tone: string }> = {
  done: { icon: CircleCheck, tone: "text-tone-success-fg" },
  now: { act: "think" },
  checking: { icon: ScanSearch, tone: "text-tone-info-fg" },
  next: { icon: Circle, tone: "text-muted-foreground" },
  waiting: { act: "you" },
  stuck: { act: "failed" },
};
/** The activity of a whole request, on its row; other states keep a plain dot. */
const HEAD_ACT: Partial<Record<Journey["state"], Act>> = { working: "think", waiting: "you", stuck: "failed" };

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** The card never grows past this share of the screen (less on phones); a long journey scrolls inside it. */
const MAX_H = "max-h-[30vh] sm:max-h-[45vh]";
/** The folded line: 24 px; on a phone an invisible area over the gaps around it makes the touch 44 px, so no text moves. */
const THIN = "min-h-6 max-sm:relative max-sm:z-1 max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-['']";
/** A square button beside a row. */
const SIDE = "inline-flex size-9 shrink-0 items-center justify-center max-sm:size-11";
const SIDE_BUTTON = cn(SIDE, "cursor-pointer text-muted-foreground hover:bg-surface-hover hover:text-foreground", FOCUS, "focus-visible:-outline-offset-2");
/** Scroll left below this many px still counts as the end (sub-pixel rounding). */
const END_SLACK_PX = 2;
/** Requests listed before "N more". */
const MAX_ROWS = 3;

function StateMark({ j }: { j: Journey }) {
  const waiting = j.waiting.length > 0;
  const act = waiting ? "you" : HEAD_ACT[j.state];
  const label = journeyWord(waiting ? "waiting" : j.state);
  return act ? <span role="img" aria-label={label} className="inline-flex shrink-0"><ActMark act={act} size={12} /></span> : <LiveDot tone={JOURNEY_TONE[j.state]} pulse={false} label={label} />;
}

/** A request's two lines: its name and state, then the bar of finished steps with where it is, or just what happens now. */
function RowText({ j, topic, word, hidePaths }: { j: Journey; topic: Topic | undefined; word: string | undefined; hidePaths: boolean | undefined }) {
  const waiting = j.waiting.length > 0;
  const { percent, text } = progressOf(j);
  const line = taskText(text, hidePaths);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        <TopicTag topic={{ ...topic, name: rowName(j.title, topic?.name) }} hidePaths={hidePaths} className="flex-1 text-sm" />
        <StateMark j={j} />
        <ToneBadge tone={waiting ? "warning" : JOURNEY_TONE[j.state]} className="shrink-0">{waiting ? journeyWord("waiting") : word ?? journeyWord(j.state)}</ToneBadge>
      </span>
      <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        {percent !== null && (
          <span aria-hidden className="h-1.5 w-12 shrink-0 overflow-hidden rounded-full bg-muted sm:w-24">
            <span style={{ width: `${percent}%` }} className={cn("block h-full motion-safe:transition-[width]", topic ? TOPIC_COLOR[topic.hue] : "bg-foreground/50")} />
          </span>
        )}
        <span title={line} className="min-w-0 truncate tabular-nums">{line}</span>
      </span>
    </span>
  );
}

/**
 * The owner's live requests above the chat, one row each: name, colour, state, and how far (bar, percent, "step 2 of 3", the step).
 * A row click chooses that request (`lib/topic.focus.ts`, again to clear); its chevron opens the details: full title, steps, the
 * measured time left and what waits on him. Text is masked in privacy mode (the host does not). Nothing live, nothing drawn.
 * Only his click minimises it to one line or opens it again (remembered in this browser): its size never follows scroll or pointer.
 * `team` (phones): how many work, in place of the state word, and the team under the steps; `onShown` says whether the card is there to hold it.
 * `onAsk` offers "Ask" per request (on phones in its details): the request is pointed at for his next message and `onAsk` opens the box.
 */
export function JourneyCard({ journeys, topics, hidePaths, onAnswer, onAsk, chatId, defaultOpen = false, team, onShown }: {
  journeys: readonly Journey[] | undefined; topics?: readonly Topic[]; hidePaths: boolean | undefined; onAnswer?: () => void; onAsk?: () => void; chatId?: string;
  defaultOpen?: boolean; team?: { word: string; node: ReactNode }; onShown?: (shown: boolean) => void;
}) {
  const list = orderJourneys(journeys);
  const [open, setOpen] = useState(defaultOpen);
  const [pick, setPick] = useState<number>();
  const [allRows, setAllRows] = useState(false);
  const [allEvents, setAllEvents] = useState(false);
  const focus = useTopicFocus(chatId ?? "");
  const bodyId = useId();
  const now = useNow(NOW_TICK_MS);
  const body = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const j = list.find((x) => x.requestId === pick) ?? list[0];
  const checkMore = () => { const el = body.current; setMore(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > END_SLACK_PX); };
  const [folded, setFolded] = useState(readFolded);
  const toggle = useRef<HTMLButtonElement>(null);
  const readOnly = useWriteMode() === false;
  useEffect(checkMore, [open, folded, j, allEvents, allRows]);
  const shown = !!j;
  useEffect(() => { onShown?.(shown); return () => onShown?.(false); }, [onShown, shown]);
  if (!j) return null;
  const tx = SAY();
  const mask = (t: string) => taskText(t, hidePaths);
  const eta = timeText(j);
  const topicOf = (o: Journey) => topics?.find((t) => t.id === o.requestId);
  const nameOf = (o: Journey) => rowName(o.title, topicOf(o)?.name);
  const askButton = (o: Journey, className: string) => onAsk && !readOnly && (
    <Button type="button" size="xs" variant="outline" className={className} aria-label={tx.askAbout(mask(nameOf(o)))} onClick={() => { pickTask(o.requestId, o.title); onAsk(); }}>{tx.ask}</Button>
  );
  // The button he pressed is gone after the change: the keyboard focus moves to the one that undoes it.
  const fold = (next: boolean) => {
    flushSync(() => setFolded(next));
    saveFolded(next);
    toggle.current?.focus();
  };
  if (folded) {
    const first = list[0]!;
    return (
      <section aria-label={tx.region} className="flex min-w-0 flex-col rounded-lg border bg-card">
        <button ref={toggle} type="button" aria-expanded={false} aria-label={tx.expand} title={tx.expand} onClick={() => fold(false)}
          className={cn("flex min-w-0 cursor-pointer items-center gap-2 px-3 text-left hover:bg-surface-hover", THIN, FOCUS, "focus-visible:-outline-offset-2")}>
          <StateMark j={first} />
          <TopicTag topic={{ ...topicOf(first), name: nameOf(first) }} hidePaths={hidePaths} className="flex-1 text-xs text-muted-foreground" />
          {list.length > 1 && <span className="shrink-0 text-xs text-muted-foreground">+{list.length - 1}</span>}
          <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </section>
    );
  }
  const rows = allRows ? list : list.slice(0, MAX_ROWS);
  const toggleDetails = (o: Journey) => {
    setOpen(!(open && o === j));
    setPick(o.requestId);
    setAllEvents(false);
  };
  const teamBeside = team && list.length > 1;
  return (
    <section aria-label={tx.region} className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card", (open || allRows) && MAX_H)}>
      <div ref={body} onScroll={checkMore} className="min-h-0 flex-1 overflow-y-auto">
        <ul className="flex flex-col">
          {rows.map((o, i) => (
            <li key={o.requestId} className={cn("flex min-w-0 items-center", i > 0 && "border-t")}>
              <button type="button" aria-pressed={focus === o.requestId} onClick={() => toggleTopic(chatId ?? "", o.requestId)}
                className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 py-1 min-h-11 text-left hover:bg-surface-hover", focus === o.requestId && "bg-accent", FOCUS, "focus-visible:-outline-offset-2")}>
                <RowText j={o} topic={topicOf(o)} hidePaths={hidePaths} word={team && list.length === 1 && o.state === "working" ? team.word : undefined} />
              </button>
              {askButton(o, "max-sm:hidden")}
              <button type="button" aria-expanded={open && o === j} aria-controls={bodyId} aria-label={tx.details(mask(nameOf(o)))} onClick={() => toggleDetails(o)} className={SIDE_BUTTON}>
                <ChevronRight aria-hidden className={cn("size-4 motion-safe:transition-transform", open && o === j && "rotate-90")} />
              </button>
              {i === 0
                ? <button ref={toggle} type="button" aria-expanded aria-label={tx.minimise} title={tx.minimise} onClick={() => fold(true)} className={SIDE_BUTTON}><Minus aria-hidden className="size-4" /></button>
                : <span aria-hidden className={SIDE} />}
            </li>
          ))}
        </ul>
        {(list.length > MAX_ROWS || teamBeside) && (
          <div className="flex items-center justify-between gap-2 border-t px-3 text-xs text-muted-foreground">
            {list.length > MAX_ROWS ? (
              <button type="button" aria-expanded={allRows} onClick={() => setAllRows((a) => !a)} className={cn("min-h-8 cursor-pointer hover:text-foreground max-sm:min-h-11", FOCUS)}>
                {allRows ? tx.fewer : tx.moreRows(list.length - MAX_ROWS)}
              </button>
            ) : <span />}
            {teamBeside && <span className="py-1">{team.word}</span>}
          </div>
        )}
        <div id={bodyId} hidden={!open} aria-live="polite" className="border-t">
          <div className="flex flex-col gap-3 px-3 py-3">
            <div className="flex min-w-0 items-start gap-2">
              <p className="min-w-0 flex-1 text-sm font-medium break-words">{mask(j.title)}</p>
              {askButton(j, "max-sm:min-w-11")}
            </div>
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
              <span>{stepsText(j)}</span>
              {eta && <span><span aria-hidden>· </span>{eta}</span>}
            </p>
            {j.cost && <p className="text-xs text-muted-foreground tabular-nums" title={tx.cost}>{requestCostText(j.cost)}</p>}
            {j.asked && <p className="text-xs break-words text-muted-foreground">{tx.asked} <span className="text-foreground">{mask(j.asked)}</span></p>}
            {j.waiting.length > 0 && (
              <ul aria-label={tx.waiting}className="flex flex-col gap-1.5">
                {j.waiting.map((w, i) => (
                  <li key={`${i}:${w}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2.5 py-1.5 text-sm text-tone-warning-fg">
                    <CirclePause aria-hidden className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 break-words">{mask(w)}</span>
                    {onAnswer && <button type="button" onClick={onAnswer} className={cn("inline-flex min-h-8 shrink-0 items-center rounded-md border border-tone-warning-border px-2.5 text-xs font-medium hover:bg-background/60 max-sm:min-h-11", FOCUS)}>{tx.answer}</button>}
                  </li>
                ))}
              </ul>
            )}
            <ol aria-label={tx.steps}className="flex flex-col gap-1">
              {j.steps.map((s, i) => {
                const v = STEP[s.state];
                return (
                  <li key={`${i}:${s.title}`} aria-current={s.state === "now" ? "step" : undefined} className={cn("flex min-w-0 items-start gap-2 text-sm", s.state === "next" && "text-muted-foreground")}>
                    {"act" in v ? <ActMark act={v.act} size={16} className="mt-0.5" /> : <v.icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", v.tone)} />}
                    <span className="min-w-0 flex-1 break-words">
                      <span className={cn(s.state === "now" && "font-medium")}>{mask(s.title)}</span>
                      <span className="text-xs text-muted-foreground"> · {stepWord(s.state)}{s.who ? ` · ${s.who}` : ""}</span>
                      {s.why && (s.state === "stuck" || s.state === "waiting") && <span className="block text-xs text-muted-foreground" title={mask(s.why)}>{mask(taskWhy(s.why))}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
            {team?.node}
            <JourneyTimeline events={j.events} now={now} hidePaths={hidePaths} all={allEvents} onToggleAll={() => setAllEvents((a) => !a)} />
          </div>
        </div>
        {more && (
          <div aria-hidden className="pointer-events-none sticky bottom-0 -mt-8 flex h-8 items-end justify-center bg-linear-to-t from-card to-transparent pb-1 text-[11px] text-muted-foreground">
            {tx.more}
          </div>
        )}
      </div>
    </section>
  );
}
