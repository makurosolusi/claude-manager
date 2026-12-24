// The timeline of one project: every request or task as a bar over time, so the owner sees how the work went and where it got stuck.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { TimelineKind, TimelineRow, TimelineState } from "../../tasks/timeline.types.ts";
import { TimelineDays } from "@/components/journey.timeline.days.tsx";
import { drawn, STATE_ICON, timelineColumns, TimelineRowView, type TimelineContext } from "@/components/journey.timeline.row.tsx";
import { FilterChips } from "@/components/requests.chips.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useTimeline } from "@/lib/journey.timeline.client.ts";
import { includesNow, percent, SCALES, spanOf, step, ticks, type JourneyRange, type Span } from "@/lib/journey.timeline.scale.ts";
import { longDay, shortDay, TIMELINE_WORDS, timelineStateWord, timelineTone } from "@/lib/journey.timeline.words.ts";
import { FILTERS, matches, type RequestFilter } from "@/lib/requests.filter.ts";
import { timeZone } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { SELECTED } from "@/lib/selected.style.ts";

/** Below this width of its box the bars give way to the list per day. */
const NARROW_PX = 640;

export interface JourneyTimelineProps {
  project: string;
  kind: TimelineKind;
  range: JourneyRange;
  onRange: (range: JourneyRange) => void;
  hidePaths: boolean | undefined;
  /** Drawn under an opened row; absent: pressing a row opens its steps. */
  renderDetails?: (row: TimelineRow) => ReactNode;
  /** Undefined for a row: no Ask on it. */
  onAskFor?: (row: TimelineRow) => (() => void) | undefined;
  /** Given: pressing a row calls it; the arrow still opens the steps. */
  onOpen?: (row: TimelineRow) => void;
  /** False: the caller draws the `RangeBar` itself. */
  bar?: false;
  /** False: the caller draws the legend and says what is not recorded, once for several timelines. */
  notes?: false;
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
      <span className="text-xs text-muted-foreground tabular-nums">{range.scale === "day" ? longDay(span.from) : `${shortDay(span.from)} – ${shortDay(span.to - 1)}`}</span>
    </div>
  );
}

export function TimelineFailed({ message, retry }: { message: string; retry: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <span>{TIMELINE_WORDS().failed} {message}</span>
      <Button type="button" size="xs" variant="outline" className="max-sm:h-11" onClick={retry}>{REQUEST_WORDS().retry}</Button>
    </p>
  );
}

export function JourneyTimeline(props: JourneyTimelineProps) {
  const { project, kind, range, onRange } = props;
  const now = Date.now();
  const tz = timeZone();
  const span = spanOf(range, now, tz);
  const box = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = box.current!;
    // Width 0 is a box that is not laid out (a hidden tab): keep what was shown.
    const measure = () => { const { width } = el.getBoundingClientRect(); if (width) setNarrow(width < NARROW_PX); };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  // The picked filter outlives a change of stretch; another project or kind starts at All.
  const of = `${project}|${kind}`;
  const [picked, setPicked] = useState<{ of: string; filter: RequestFilter }>({ of, filter: "all" });
  if (picked.of !== of) setPicked({ of, filter: "all" });
  return (
    <div ref={box} className="flex min-w-0 flex-col gap-2">
      {props.bar !== false && <RangeBar range={range} onRange={onRange} />}
      {/* A new stretch is a new read: nothing of the last one stays on screen. */}
      <Rows key={`${of}|${span.from}|${span.to}`} {...props} span={span} now={now} narrow={narrow}
        filter={picked.filter} onFilter={(filter) => setPicked({ of, filter })} />
    </div>
  );
}

const match = (r: TimelineRow, filter: RequestFilter): boolean =>
  r.state === "unknown" ? filter === "all" || (filter === "open" && r.closedAt === null) : matches({ state: r.state }, filter);

type RowsProps = JourneyTimelineProps & { span: Span; now: number; narrow: boolean; filter: RequestFilter; onFilter: (filter: RequestFilter) => void };

function Rows({ project, kind, range, hidePaths, renderDetails, onAskFor, onOpen, notes, span, now, narrow, filter, onFilter }: RowsProps) {
  const t = TIMELINE_WORDS();
  const words = REQUEST_WORDS();
  const picked = filter === "done" || filter === "cancelled" ? filter : undefined;
  const read = useTimeline(project, kind, span, includesNow(span, now), picked);
  const [steps, setSteps] = useState<ReadonlySet<number>>(new Set());
  const [details, setDetails] = useState<number | null>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const { page, latest, unfiltered } = read;
  if (!latest) return read.fail ? <TimelineFailed message={read.fail.message} retry={() => void read.reload()} /> : <p role="status" className="text-sm text-muted-foreground">{words.loading}</p>;

  const ctx: TimelineContext = { span, now, hidePaths, renderDetails, onAskFor, onOpen };
  const openRows = unfiltered.filter((r) => r.closedAt === null);
  // An older host sends no counts: then the loaded rows are all there is to count.
  const sums = latest.counts ?? { open: openRows.length, done: unfiltered.filter((r) => r.state === "done").length, cancelled: unfiltered.filter((r) => r.state === "cancelled").length };
  const total = sums.open + sums.done + sums.cancelled;
  const counts = {
    ...(Object.fromEntries(FILTERS.map((f) => [f, openRows.filter((r) => match(r, f)).length])) as Record<RequestFilter, number>),
    ...sums, all: total,
  };
  const rows = page?.rows.filter((r) => match(r, filter)) ?? [];
  // Open and its parts are filtered here, so further pages add nothing once every open row is loaded.
  const nothingMore = filter !== "all" && !picked && openRows.length >= sums.open;
  const states = new Set<TimelineState>(rows.flatMap((r) => [r, ...(steps.has(r.id) ? r.steps : [])]).flatMap((bar) => drawn(bar, ctx).map((p) => p.state)));
  for (const r of rows) states.add(r.state);
  const move = (from: number, by: -1 | 1) => {
    const to = rows[from + by];
    if (to) buttons.current.get(to.id)?.focus();
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {read.fail && <TimelineFailed message={read.fail.message} retry={() => void read.reload()} />}
      {(total > 0 || filter !== "all") && <FilterChips counts={counts} filter={filter} onPick={onFilter} />}
      {!page && !read.fail && <p role="status" className="text-sm text-muted-foreground">{words.loading}</p>}
      {page && !rows.length && <p className="text-sm text-muted-foreground">{total > 0 || filter !== "all" ? words.noMatch : t.empty}</p>}
      {rows.length > 0 && narrow && <TimelineDays rows={rows} ctx={ctx} />}
      {rows.length > 0 && !narrow && (
        <div data-timeline="bars" className="min-w-0">
          <div aria-hidden className={cn(timelineColumns(!!onAskFor), "text-[11px] text-muted-foreground")}>
            <span className="relative col-start-4 h-4 min-w-0 overflow-hidden">
              {ticks(range.scale, span, timeZone(), words.locale).map((tick) => <span key={tick.at} className="absolute whitespace-nowrap" style={{ left: `${percent(tick.at, span)}%` }}>{tick.label}</span>)}
            </span>
          </div>
          <ul aria-label={t.list} className="flex min-w-0 flex-col">
            {rows.map((row, i) => (
              <TimelineRowView key={row.id} row={row} ctx={ctx} stepsOpen={steps.has(row.id)} detailsOpen={details === row.id}
                onSteps={(open) => setSteps((s) => new Set(open ? [...s, row.id] : [...s].filter((id) => id !== row.id)))}
                onDetails={(open) => setDetails(open ? row.id : null)}
                onMove={(by) => move(i, by)}
                buttonRef={(el) => { if (el) buttons.current.set(row.id, el); else buttons.current.delete(row.id); }} />
            ))}
          </ul>
        </div>
      )}
      {notes !== false && states.size > 0 && !narrow && <Legend states={[...states]} />}
      {read.moreFail && <TimelineFailed message={read.moreFail.message} retry={() => void read.more()} />}
      {page?.next && !nothingMore && !read.moreFail && <Button type="button" size="xs" variant="outline" className="self-start max-sm:h-11" disabled={read.loading} onClick={() => void read.more()}>{read.loading ? words.loading : t.more}</Button>}
      {(notes !== false || latest.knownFrom !== null) && (
        <p className="text-xs text-muted-foreground">{[notes !== false && t.notRecorded, latest.knownFrom !== null && t.since(shortDay(latest.knownFrom))].filter(Boolean).join(" ")}</p>
      )}
    </div>
  );
}
