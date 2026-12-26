// The timeline of one project: a Gantt of every request or task, so the owner sees how the work went and where it got stuck.
// On a narrow box it is a list per day.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { TimelineBar, TimelineKind, TimelineRow, TimelineState } from "../../tasks/timeline.types.ts";
import { searchWords } from "../../tasks/search.match.ts";
import { MatchLine } from "@/components/search.results.tsx";
import { GanttArrows } from "@/components/gantt.arrows.tsx";
import { GanttFrame, type GanttFrameProps } from "@/components/gantt.frame.tsx";
import { drawn, STATE_ICON } from "@/components/gantt.history.tsx";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { isHostDownText } from "@/lib/host.down.ts";
import { GanttTask } from "@/components/gantt.row.tsx";
import { TimelineDays } from "@/components/journey.timeline.days.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { GanttUnit } from "@/lib/gantt.scale.ts";
import { countsOf, matchCount, matchesRow, oldestOf, searchedRows, useGanttView, useNarrow, useOpenSteps, useStable, useTimeline } from "@/lib/journey.timeline.client.ts";
import { includesNow, SCALES, spanOf, step, type JourneyRange, type Span } from "@/lib/journey.timeline.scale.ts";
import { longDay, shortDay, TIMELINE_WORDS, timelineStateWord, timelineTone } from "@/lib/journey.timeline.words.ts";
import type { RequestFilter } from "@/lib/requests.filter.ts";
import { timeZone } from "@/lib/requests.store.ts";
import { REQUEST_WORDS, requestChips } from "@/lib/requests.words.ts";
import { SELECTED } from "@/lib/selected.style.ts";

/** The chart's "now" moves once a minute, so a redraw for anything else leaves the memoised rows alone. */
export const chartNow = (): number => Math.ceil(Date.now() / 60_000) * 60_000;

export interface JourneyTimelineProps {
  project: string;
  kind: TimelineKind;
  range: JourneyRange;
  onRange: (range: JourneyRange) => void;
  hidePaths: boolean | undefined;
  /** Drawn for a pressed request: in the pane under the chart, or under the line of the list per day. */
  renderDetails?: (row: TimelineRow) => ReactNode;
  /** Undefined for a row: no Ask on it. */
  onAskFor?: (row: TimelineRow) => (() => void) | undefined;
  /** Given: pressing a request or a step calls it, and there is no pane. */
  onOpen?: (bar: TimelineBar) => void;
  /** The request or step the caller has open: `onBar` is told it as each read has it. */
  openId?: number | null;
  onBar?: (bar: TimelineBar) => void;
  /** False: the caller draws the `RangeBar` itself. */
  bar?: false;
  /** False: the caller draws the legend and says what is not recorded, once for several timelines. */
  notes?: false;
  /** A search: the host keeps the rows of the stretch that match it. */
  q?: string;
  /** Set: the caller says how many match, this gets the number of this timeline, null while it is not known. */
  onFound?: (found: number | null) => void;
}

export function Legend({ states }: { states: readonly TimelineState[] }) {
  return (
    <ul aria-label={TIMELINE_WORDS().legend} className="flex min-w-0 flex-wrap gap-1">
      {states.map((state) => {
        const Icon = STATE_ICON[state];
        return (
          <li key={state} className={cn("inline-flex items-center gap-1 rounded border px-1.5 text-[11px] leading-5", state === "unknown" && "border-dashed", TONE_CLASSES[timelineTone(state)].badge)}>
            <Icon aria-hidden className="size-3" />{timelineStateWord(state)}
          </li>
        );
      })}
    </ul>
  );
}

/** The controls of the list per day; the chart has its own toolbar. */
export function RangeBar({ range, onRange }: Pick<JourneyTimelineProps, "range" | "onRange">) {
  const t = TIMELINE_WORDS();
  const now = Date.now();
  const tz = timeZone();
  const span = spanOf(range, now, tz);
  const nav = "max-sm:h-11 max-sm:min-w-11";
  const previous = useRef<HTMLButtonElement>(null);
  // A button that is about to be disabled or removed would drop the keyboard focus to the page.
  const keepFocus = (button: HTMLElement) => { if (document.activeElement === button) previous.current?.focus(); };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <div role="group" aria-label={t.scaleLabel} className="flex gap-1">
        {SCALES.map((s) => (
          <button key={s} type="button" aria-pressed={s === range.scale} onClick={() => onRange({ scale: s, at: range.at })}
            className={cn("min-h-6 cursor-pointer rounded-md border px-2 text-xs max-sm:min-h-11 max-sm:px-3", s === range.scale ? SELECTED : "text-muted-foreground hover:bg-surface-hover", FOCUS)}>{t.scale[s]}</button>
        ))}
      </div>
      <Button ref={previous} type="button" size="xs" variant="outline" className={nav} aria-label={t.previous} title={t.previous} onClick={() => onRange(step(range, -1, now, tz))}><ChevronLeft aria-hidden /></Button>
      <Button type="button" size="xs" variant="outline" className={nav} aria-label={t.next} title={t.next} disabled={span.to > now} onClick={(e) => { const to = step(range, 1, now, tz); if (spanOf(to, now, tz).to > now) keepFocus(e.currentTarget); onRange(to); }}><ChevronRight aria-hidden /></Button>
      {range.at !== null && <Button type="button" size="xs" variant="outline" className={nav} onClick={(e) => { keepFocus(e.currentTarget); onRange({ scale: range.scale, at: null }); }}>{t.today}</Button>}
      <span className="text-xs text-muted-foreground tabular-nums">{range.scale === "hour" ? longDay(span.from) : `${shortDay(span.from)} – ${shortDay(span.to - 1)}`}</span>
    </div>
  );
}

/** `retry` is left out where the button that asked is still there. */
export function TimelineFailed({ message, retry }: { message: string; retry?: () => void }) {
  if (retry && isHostDownText(message)) return <HostDownNotice onStarted={retry} />;
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <span>{TIMELINE_WORDS().failed} {message}</span>
      {retry && <Button type="button" size="xs" variant="outline" className="max-sm:h-11" onClick={retry}>{REQUEST_WORDS().retry}</Button>}
    </p>
  );
}

/**
 * The next page: read by itself each time this button comes into view, and by pressing it. After a failed read it waits to
 * be pressed, so a lost connection is never asked again and again.
 */
export function MoreRows({ loading, failed, onMore, className }: { loading: boolean; failed: boolean; onMore: () => void; className?: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const appeared = useStable(() => { if (!loading && !failed) onMore(); });
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    let inView = false;
    const seen = new IntersectionObserver((entries) => {
      const now = entries.at(-1)!.isIntersecting;
      if (now && !inView) appeared();
      inView = now;
    });
    seen.observe(button.current!);
    return () => seen.disconnect();
  }, []);
  return <Button ref={button} type="button" size="xs" variant="outline" className={cn("self-start", className)} disabled={loading} onClick={onMore}>{loading ? REQUEST_WORDS().loading : TIMELINE_WORDS().more}</Button>;
}

export interface GanttLinesProps {
  rows: readonly TimelineRow[];
  isOpen: (id: number) => boolean;
  selected: number | null;
  now: number;
  from: number;
  unit: GanttUnit;
  hidePaths: boolean | undefined;
  onOpen?: (bar: TimelineBar) => void;
  onToggle: (id: number, open: boolean) => void;
  onAskFor?: (row: TimelineRow) => (() => void) | undefined;
}

/** The chart's lines for these requests. */
export function GanttLines({ rows, isOpen, selected, onAskFor, ...shared }: GanttLinesProps) {
  // Only request lines carry Ask, so the bar handed back is the row itself.
  const ask = useStable((bar: TimelineBar) => onAskFor?.(bar as TimelineRow)?.());
  return (
    <div className="relative" data-requests={rows.map((r) => r.id).join()}>
      <GanttArrows bars={rows.flatMap((r) => [r, ...r.steps])} now={shared.now} from={shared.from} unit={shared.unit} />
      {rows.map((row) => <GanttTask key={row.id} {...shared} row={row} open={isOpen(row.id)} selected={selected ?? undefined} onAsk={onAskFor?.(row) ? ask : undefined} />)}
    </div>
  );
}

/** The docked pane for the picked line: a request with its details, a step with its history only. */
export function paneOf(rows: readonly TimelineRow[], selected: number | null, render: ((row: TimelineRow) => ReactNode) | undefined, onClose: () => void): GanttFrameProps["pane"] {
  const row = rows.find((r) => r.id === selected || r.steps.some((s) => s.id === selected));
  if (!row) return undefined;
  const own = row.id === selected;
  return { bar: own ? row : row.steps.find((s) => s.id === selected)!, onClose, children: own ? render?.(row) : undefined };
}

export function useOpenBar(rows: readonly TimelineRow[], { openId, onBar }: Pick<JourneyTimelineProps, "openId" | "onBar">): void {
  const bar = openId == null ? undefined : rows.flatMap((r) => [r, ...r.steps]).find((b) => b.id === openId);
  useEffect(() => { if (bar) onBar?.(bar); }, [bar]);
}

export function JourneyTimeline(props: JourneyTimelineProps) {
  const { project, kind, range, onRange } = props;
  const [box, narrow] = useNarrow();
  // The picked filter outlives a change of stretch; another project or kind starts at All.
  const of = `${project}|${kind}`;
  const [picked, setPicked] = useState<{ of: string; filter: RequestFilter }>({ of, filter: "all" });
  if (picked.of !== of) setPicked({ of, filter: "all" });
  return (
    <div ref={box} className={cn("flex min-w-0 flex-col gap-2", narrow === false && "min-h-0 flex-1")}>
      {narrow && props.bar !== false && <RangeBar range={range} onRange={onRange} />}
      {narrow !== null && <Rows key={of} {...props} narrow={narrow} filter={picked.filter} onFilter={(filter) => setPicked({ of, filter })} />}
    </div>
  );
}

type RowsProps = JourneyTimelineProps & { narrow: boolean; filter: RequestFilter; onFilter: (filter: RequestFilter) => void };

function Rows({ project, kind, range, onRange, hidePaths, renderDetails, onAskFor, onOpen, openId, onBar, notes, q, onFound, narrow, filter: chosen, onFilter }: RowsProps) {
  const find = searchWords(q);
  // The chips' counts are of every row, so a search shows none and reads all states.
  const filter = find.length ? "all" : chosen;
  const t = TIMELINE_WORDS();
  const words = REQUEST_WORDS();
  const now = chartNow();
  const tz = timeZone();
  const gantt = useGanttView(range, now, tz);
  const span: Span = narrow ? spanOf(range, now, tz) : gantt.view;
  const picked = filter === "done" || filter === "cancelled" ? filter : undefined;
  const read = useTimeline(project, kind, span, !narrow || includesNow(span, now), picked, find.length ? q : "");
  const steps = useOpenSteps();
  const [selected, setSelected] = useState<number | null>(null);
  const open = useStable((bar: TimelineBar) => (onOpen ? onOpen(bar) : setSelected((id) => (id === bar.id ? null : bar.id))));
  const { page, latest, unfiltered } = read;
  useOpenBar([...(page?.rows ?? []), ...unfiltered], { openId, onBar });
  const found = find.length && page ? matchCount(page, find) : null;
  useEffect(() => onFound?.(found), [found]);
  if (!latest) return read.fail ? <TimelineFailed message={read.fail.message} retry={() => void read.reload()} /> : <p role="status" className="text-sm text-muted-foreground">{words.loading}</p>;

  const counts = countsOf(latest, unfiltered);
  const rows = page ? searchedRows(page, find).filter((r) => matchesRow(r, filter)) : [];
  // Open and its parts are filtered here, so further pages add nothing once every open row is loaded.
  const nothingMore = filter !== "all" && !picked && unfiltered.filter((r) => r.closedAt === null).length >= counts.open;
  const states = new Set<TimelineState>(rows.flatMap((r) => [r, ...(steps.isOpen(r.id) ? r.steps : [])]).flatMap((bar) => drawn(bar, { span, now }).map((p) => p.state)));
  for (const r of rows) states.add(r.state);
  const empty = page && !rows.length ? (counts.all > 0 || filter !== "all" ? words.noMatch : t.empty) : !page && !read.fail ? words.loading : null;
  const next = !!page?.next && !nothingMore;
  const more = (read.moreFail || next) && (
    <>
      {read.moreFail && <TimelineFailed message={read.moreFail.message} />}
      {next && <MoreRows className="max-sm:h-11" loading={read.loading} failed={!!read.moreFail} onMore={() => void read.more()} />}
    </>
  );
  // The line above says that nothing matches.
  const note = !empty || (found === 0 && !onFound) ? null : <p role={page ? undefined : "status"} className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", !narrow && "min-h-0 flex-1")}>
      {read.fail && <TimelineFailed message={read.fail.message} retry={() => void read.reload()} />}
      {found !== null && !onFound && <MatchLine q={q!} n={found} />}
      {!find.length && (counts.all > 0 || filter !== "all") && <FilterChips label={REQUEST_WORDS().filterLabel} value={filter} allValue="all" onChange={onFilter} options={requestChips(counts)} />}
      {narrow ? (
        <>
          {note}
          {rows.length > 0 && <TimelineDays rows={rows} ctx={{ span, now, hidePaths, renderDetails, onAskFor, onOpen }} />}
          {more}
        </>
      ) : (
        <GanttFrame className="min-h-96 flex-1" label={t.list} unit={range.scale} onUnit={(scale) => onRange({ scale, at: range.at })}
          view={span} at={range.at} onAt={(at) => onRange({ scale: range.scale, at })} onNearStart={() => gantt.older(oldestOf(latest, [...unfiltered, ...rows]))}
          now={now} hidePaths={hidePaths} onOpenAll={() => steps.setAll(true)} onCloseAll={() => steps.setAll(false)}
          footer={(note || more) && <>{note}{more}</>}
          pane={onOpen ? undefined : paneOf(rows, selected, renderDetails, () => setSelected(null))}>
          <GanttLines rows={rows} isOpen={steps.isOpen} selected={selected} now={now} from={span.from} unit={range.scale} hidePaths={hidePaths}
            onOpen={onOpen || renderDetails ? open : undefined} onToggle={steps.toggle} onAskFor={onAskFor} />
        </GanttFrame>
      )}
      {notes !== false && states.size > 0 && !narrow && <Legend states={[...states]} />}
      {(notes !== false || latest.knownFrom !== null) && (
        <p className="text-xs text-muted-foreground">{[notes !== false && t.notRecorded, latest.knownFrom !== null && t.since(shortDay(latest.knownFrom))].filter(Boolean).join(" ")}</p>
      )}
    </div>
  );
}
