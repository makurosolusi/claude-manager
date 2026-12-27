import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight, ChevronsUpDown, MessageCircleQuestion, Minus } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import type { Journey } from "../../board/journey.types.ts";
import { SENTENCE } from "@/components/requests.row.tsx";
import { StateBadge } from "@/components/state.badge.tsx";
import { TOPIC_COLOR, TopicTag } from "@/components/topic.tag.tsx";
import { JourneyDetails } from "@/components/workspace.journey.details.tsx";
import { useDrawnCards } from "@/components/workspace.journey.incard.tsx";
import { usePresence } from "@/components/workspace.journey.presence.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { toggleTopic, useTopicFocus } from "@/lib/topic.focus.ts";
import { journeyKind, journeyLabel, orderJourneys, progressOf, readFolded, revealDelta, rowName, saveFolded } from "@/lib/workspace.journey.ts";
import { useShortWindow } from "@/lib/short.window.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    region: "Your request", more: "More below",
    details: (name: string) => `Details of ${name}`, inChat: (name: string) => `Show in the chat: ${name}`, moreRows: (n: number) => `${n} more`, fewer: "Show fewer",
    minimise: "Minimise to one line", expand: "Show the running requests",
    ask: "Ask", askAbout: (name: string) => `Ask about: ${name}`,
  },
  {
    region: "My requests", more: "Masih ada di bawah",
    details: (name) => `Rincian ${name}`, inChat: (name) => `Tampilkan di chat: ${name}`, moreRows: (n) => `${n} lagi`, fewer: "Tampilkan lebih sedikit",
    minimise: "Kecilkan jadi satu baris", expand: "Tampilkan lagi permintaan yang berjalan",
    ask: "Tanya", askAbout: (name) => `Tanya tentang: ${name}`,
  },
);

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** The card never grows past this share of the screen (less on phones); a long journey scrolls inside it. */
const MAX_H = "max-h-[30vh] sm:max-h-[45vh]";
/** More room while a request's details are open, so they show under its row. */
const MAX_H_OPEN = "max-h-[45vh] sm:max-h-[60vh]";
/** The folded line: 24 px; on a phone an invisible area over the gaps around it makes the touch 44 px, so no text moves. */
const THIN = "min-h-6 max-sm:relative max-sm:z-1 max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-['']";
/** A square button beside a row. */
const SIDE = "inline-flex size-9 shrink-0 items-center justify-center max-sm:size-11";
const SIDE_BUTTON = cn(SIDE, "cursor-pointer text-muted-foreground hover:bg-surface-hover hover:text-foreground", FOCUS, "focus-visible:-outline-offset-2");
/** Scroll left below this many px still counts as the end (sub-pixel rounding). */
const END_SLACK_PX = 2;
/** Requests listed before "N more". */
const MAX_ROWS = 3;

/** The colour, icon and movement the "My requests" card gives this request. */
function lookOf(j: Journey, now: number) {
  const { kind, lying } = journeyKind(j, now);
  const [tone, Icon, motion] = SENTENCE[kind];
  return { tone: lying ? "danger" as const : tone, Icon, motion };
}

/** A request's two lines: its name and state, then the bar of finished steps with where it is, or just what happens now. */
function RowText({ j, topic, word, hidePaths, now }: { j: Journey; topic: Topic | undefined; word: string | undefined; hidePaths: boolean | undefined; now: number }) {
  const { percent, text } = progressOf(j);
  const line = taskText(text, hidePaths);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      {/* A long state goes under the name instead of squeezing it. */}
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <TopicTag topic={{ ...topic, name: rowName(j.title, topic?.name) }} hidePaths={hidePaths} className="min-w-32 flex-1 text-sm" />
        {/* No picture: the row's StateBadge already shows this state. */}
        <ToneBadge tone={lookOf(j, now).tone} icon={null} className="shrink-0">{word ?? journeyLabel(j, now)}</ToneBadge>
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
 * A row click chooses that request (`lib/topic.focus.ts`, again to clear); its chevron opens the details right under the row
 * (`workspace.journey.details.tsx`), one at a time, and the card scrolls inside itself to show them; for a request whose live card is
 * drawn in the chat, it leads to that card instead (`workspace.journey.incard.tsx`). Text is masked in privacy mode
 * (the host does not). Nothing live, nothing drawn.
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
  const [choice, setFolded] = useState(readFolded);
  const short = useShortWindow();
  const folded = choice ?? short;
  const toggle = useRef<HTMLButtonElement>(null);
  const openRow = useRef<HTMLLIElement>(null);
  /** His click opened a row: show it once it is drawn. A data update never scrolls. */
  const reveal = useRef(false);
  const readOnly = useWriteMode() === false;
  const cardOf = useDrawnCards(chatId ?? "");
  useLayoutEffect(() => {
    const box = body.current;
    const row = openRow.current;
    if (!reveal.current || !box || !row) return;
    reveal.current = false;
    const at = row.getBoundingClientRect();
    box.scrollTop += revealDelta(at.top - box.getBoundingClientRect().top, at.height, box.clientHeight);
    checkMore();
  }, [open, pick]);
  useEffect(checkMore, [open, folded, j, allEvents, allRows]);
  const shown = !!j;
  useEffect(() => { onShown?.(shown); return () => onShown?.(false); }, [onShown, shown]);
  // Kept while folded too, so opening the card shows its rows at once.
  const rows = usePresence(allRows ? list : list.slice(0, MAX_ROWS), (o) => o.requestId);
  if (!j) return null;
  const tx = SAY();
  const mask = (t: string) => taskText(t, hidePaths);
  const topicOf = (o: Journey) => topics?.find((t) => t.id === o.requestId);
  const nameOf = (o: Journey) => rowName(o.title, topicOf(o)?.name);
  const askButton = (o: Journey, className: string) => onAsk && !readOnly && (
    <Button type="button" size="xs" variant="outline" className={className} aria-label={tx.askAbout(mask(nameOf(o)))} onClick={() => { pickTask(o.requestId, o.title); onAsk(); }}><MessageCircleQuestion aria-hidden className="max-sm:hidden" />{tx.ask}</Button>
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
      <section aria-label={tx.region} className="flex min-w-0 flex-col rounded-lg bg-card">
        <button ref={toggle} type="button" aria-expanded={false} aria-label={tx.expand} title={tx.expand} onClick={() => fold(false)}
          className={cn("flex min-w-0 cursor-pointer items-center gap-2 px-3 text-left hover:bg-surface-hover", THIN, FOCUS, "focus-visible:-outline-offset-2")}>
          <span title={journeyLabel(first, now)} className="inline-flex shrink-0"><StateBadge size="sm" {...lookOf(first, now)} /></span>
          <TopicTag topic={{ ...topicOf(first), name: nameOf(first) }} hidePaths={hidePaths} className="flex-1 text-xs text-muted-foreground" />
          {list.length > 1 && <span className="shrink-0 text-xs text-muted-foreground">+{list.length - 1}</span>}
          <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </section>
    );
  }
  const head = rows.findIndex((r) => !r.leaving);
  const toggleDetails = (o: Journey) => {
    const opens = !(open && o === j);
    reveal.current = opens;
    setOpen(opens);
    setPick(o.requestId);
    setAllEvents(false);
  };
  const teamBeside = team && list.length > 1;
  return (
    <section aria-label={tx.region} className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg bg-card", open && !cardOf(j.requestId) ? MAX_H_OPEN : allRows && MAX_H)}>
      <div ref={body} onScroll={checkMore} className="min-h-0 flex-1 overflow-y-auto">
        <ul className="flex flex-col">
          {rows.map(({ item: o, leaving, ref }, i) => {
            // With its card in the chat the details are there: the chevron leads to it, and the strip does not repeat them.
            const show = cardOf(o.requestId);
            const opened = !show && open && o === j;
            const detailsId = `${bodyId}-${o.requestId}`;
            return (
              <li key={o.requestId} ref={(node) => { ref(node); if (opened) openRow.current = node; }} inert={leaving} className={cn("flex min-w-0 flex-col", i > 0 && "border-t")}>
                <div className="flex min-w-0 items-center">
                  <button type="button" aria-pressed={focus === o.requestId} onClick={() => toggleTopic(chatId ?? "", o.requestId)}
                    className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 py-1 min-h-11 text-left hover:bg-surface-hover", focus === o.requestId && "bg-accent", FOCUS, "focus-visible:-outline-offset-2")}>
                    <StateBadge size="sm" {...lookOf(o, now)} />
                    <RowText j={o} topic={topicOf(o)} hidePaths={hidePaths} now={now} word={team && list.length === 1 && journeyKind(o, now).kind === "working" ? team.word : undefined} />
                  </button>
                  {/* On a phone "Ask" is in the strip's details, which a row with a card does not open. */}
                  {askButton(o, show ? "max-sm:min-h-11 max-sm:min-w-11" : "max-sm:hidden")}
                  {show ? (
                    <button type="button" aria-label={tx.inChat(mask(nameOf(o)))} title={tx.inChat(mask(nameOf(o)))} onClick={show} className={SIDE_BUTTON}>
                      <ChevronRight aria-hidden className="size-4" />
                    </button>
                  ) : (
                    <button type="button" aria-expanded={opened} aria-controls={detailsId} aria-label={tx.details(mask(nameOf(o)))} onClick={() => toggleDetails(o)} className={SIDE_BUTTON}>
                      <ChevronRight aria-hidden className={cn("size-4 motion-safe:transition-transform", opened && "rotate-90")} />
                    </button>
                  )}
                  {i === head
                    ?<button ref={toggle} type="button" aria-expanded aria-label={tx.minimise} title={tx.minimise} onClick={() => fold(true)} className={SIDE_BUTTON}><Minus aria-hidden className="size-4" /></button>
                    : <span aria-hidden className={SIDE} />}
                </div>
                <div id={detailsId} hidden={!opened} aria-live="polite" className="border-t">
                  {!show && o === j && (
                    <JourneyDetails j={o} name={topicOf(o)?.name} hidePaths={hidePaths} now={now} ask={askButton(o, "max-sm:min-w-11 sm:hidden")} onAnswer={onAnswer}
                      allEvents={allEvents} onToggleAll={() => setAllEvents((a) => !a)} team={team?.node} />
                  )}
                </div>
              </li>
            );
          })}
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
        {more && (
          <div aria-hidden className="pointer-events-none sticky bottom-0 -mt-8 flex h-8 items-end justify-center bg-linear-to-t from-card to-transparent pb-1 text-[11px] text-muted-foreground">
            {tx.more}
          </div>
        )}
      </div>
    </section>
  );
}
