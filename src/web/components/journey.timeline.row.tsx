// One request or task on the wide timeline: its name, its bar over time, and (opened) its steps and details.
import { useId, type KeyboardEvent, type ReactNode } from "react";
import { AlarmClock, Archive, ArrowLeft, Ban, Check, ChevronRight, ChevronsRight, CircleHelp, Clock, Flag, Gavel, Hand, Inbox, OctagonAlert, Pause, Play, Search, Undo2, X, type LucideIcon } from "lucide-react";
import type { TimelineBar, TimelineMark, TimelineRow, TimelineState } from "../../tasks/timeline.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { includesNow, percent, type Span } from "@/lib/journey.timeline.scale.ts";
import { barText, markText, shortDay, TIMELINE_WORDS, timelineStateWord, timelineTone } from "@/lib/journey.timeline.words.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";

export const STATE_ICON: Record<TimelineState, LucideIcon> = {
  working: Play, waiting: Hand, done: Check, stuck: OctagonAlert, paused: Pause, next: ChevronsRight, received: Inbox,
  checking: Search, cancelled: Ban, later: Clock, kept: Archive, unknown: CircleHelp,
};
const MARK_ICON: Record<TimelineMark["kind"], LucideIcon> = { sent_back: Undo2, put_off: AlarmClock, decision: Gavel, finished: Flag, cancelled: X };
/** A piece at least this wide (percent of the track) has room for its word beside its icon. */
const WORD_FROM_PERCENT = 14;

export interface TimelineContext {
  span: Span;
  now: number;
  hidePaths: boolean | undefined;
  renderDetails?: (row: TimelineRow) => ReactNode;
  onAskFor?: (row: TimelineRow) => (() => void) | undefined;
  onOpen?: (row: TimelineRow) => void;
}

/**
 * The columns of the dates, every row and every step: arrow, name, "started earlier", track, Ask. Only the name and the track
 * flex, so a date falls at the same x everywhere. Nothing that uses it may have horizontal padding: it would move the track.
 */
export const timelineColumns = (ask: boolean): string =>
  cn("grid min-w-0 items-center gap-x-1", ask ? "grid-cols-[1.5rem_minmax(0,1fr)_4rem_minmax(0,3fr)_4rem]" : "grid-cols-[1.5rem_minmax(0,1fr)_4rem_minmax(0,3fr)]");

/** The pieces of a bar that fall in the span, as percents of it. */
export function drawn(bar: TimelineBar, { span, now }: Pick<TimelineContext, "span" | "now">) {
  return bar.pieces
    .filter((p) => p.from < span.to && (p.to ?? now) > span.from)
    .map((p) => ({ state: p.state, from: p.from, left: percent(p.from, span), width: percent(p.to ?? now, span) - percent(p.from, span) }));
}

function Track({ bar, ctx }: { bar: TimelineBar; ctx: TimelineContext }) {
  return (
    <>
      <span aria-hidden className="flex min-w-0 items-center justify-end gap-0.5 overflow-hidden text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        {bar.askedAt < ctx.span.from && <><ArrowLeft className="size-3 shrink-0" />{shortDay(bar.askedAt)}</>}
      </span>
      <span aria-hidden className="relative h-6 min-w-0 rounded bg-muted/40">
        {drawn(bar, ctx).map((p) => {
          const Icon = STATE_ICON[p.state];
          const word = timelineStateWord(p.state);
          return (
            <span key={p.from} data-piece={p.state} title={word} style={{ left: `${p.left}%`, width: `${p.width}%` }}
              className={cn("absolute inset-y-0 flex min-w-4 items-center justify-center gap-1 overflow-hidden rounded border text-[11px]", p.state === "unknown" && "border-dashed", TONE_CLASSES[timelineTone(p.state)].badge)}>
              <Icon className="size-3 shrink-0" />
              {p.width >= WORD_FROM_PERCENT && <span className="truncate">{word}</span>}
            </span>
          );
        })}
        {bar.marks.filter((m) => m.at >= ctx.span.from && m.at < ctx.span.to).map((m) => {
          const Icon = MARK_ICON[m.kind];
          return (
            <span key={`${m.kind}:${m.at}`} title={markText(m)} style={{ left: `${percent(m.at, ctx.span)}%` }} className="absolute -top-1 -translate-x-1/2 rounded-full border bg-background p-px text-foreground">
              <Icon className="size-2.5" />
            </span>
          );
        })}
        {includesNow(ctx.span, ctx.now) && <span data-today title={TIMELINE_WORDS().now} style={{ left: `${percent(ctx.now, ctx.span)}%` }} className="absolute -inset-y-1 w-px bg-primary" />}
      </span>
    </>
  );
}

interface RowProps {
  row: TimelineRow;
  ctx: TimelineContext;
  stepsOpen: boolean;
  detailsOpen: boolean;
  onSteps: (open: boolean) => void;
  onDetails: (open: boolean) => void;
  onMove: (by: -1 | 1) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}

export function TimelineRowView({ row, ctx, stepsOpen, detailsOpen, onSteps, onDetails, onMove, buttonRef }: RowProps) {
  const t = TIMELINE_WORDS();
  const stepsId = useId();
  const detailsId = useId();
  const name = taskText(row.title, ctx.hidePaths);
  const onAsk = ctx.onAskFor?.(row);
  const columns = timelineColumns(!!ctx.onAskFor);
  const details = ctx.onOpen ? undefined : ctx.renderDetails;
  const said = [barText(name, row), ...(row.askedAt < ctx.span.from ? [t.startedOn(shortDay(row.askedAt))] : [])].join(". ");
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") onMove(e.key === "ArrowDown" ? 1 : -1);
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") onSteps(e.key === "ArrowRight");
    else return;
    e.preventDefault();
  };
  return (
    <li className="flex min-w-0 flex-col border-t first:border-t-0">
      <div className={columns}>
        <button type="button" aria-label={t.steps(name)} aria-expanded={stepsOpen} aria-controls={stepsId} onClick={() => onSteps(!stepsOpen)}
          className={cn("flex size-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-surface-hover max-sm:size-11", FOCUS)}>
          <ChevronRight aria-hidden className={cn("size-4 text-muted-foreground motion-safe:transition-transform", stepsOpen && "rotate-90")} />
        </button>
        <button type="button" ref={buttonRef} aria-label={said} aria-expanded={ctx.onOpen ? undefined : details ? detailsOpen : stepsOpen} aria-controls={ctx.onOpen ? undefined : details ? detailsId : stepsId}
          onClick={() => (ctx.onOpen ? ctx.onOpen(row) : details ? onDetails(!detailsOpen) : onSteps(!stepsOpen))} onKeyDown={keys}
          className={cn("col-span-3 grid min-h-11 min-w-0 cursor-pointer grid-cols-subgrid items-center rounded-md py-1.5 text-left hover:bg-surface-hover", FOCUS)}>
          <span className="line-clamp-2 min-w-0 text-sm font-medium break-words">{name}</span>
          <Track bar={row} ctx={ctx} />
        </button>
        {onAsk && <Button type="button" size="xs" variant="outline" className="min-w-0 max-sm:h-11 max-sm:min-w-11" aria-label={REQUEST_WORDS().askAbout(name)} onClick={() => { pickTask(row.id, row.title); onAsk(); }}>{REQUEST_WORDS().ask}</Button>}
      </div>
      <div id={stepsId} hidden={!stepsOpen} className="min-w-0">
        {stepsOpen && (
          <ul className="flex min-w-0 flex-col">
            {row.steps.map((s) => (
              <li key={s.id} className={cn(columns, "py-1")}>
                <span aria-hidden className="col-start-2 line-clamp-2 min-w-0 pl-2 text-xs break-words text-muted-foreground">{taskText(s.title, ctx.hidePaths)}</span>
                <span className="sr-only">{barText(taskText(s.title, ctx.hidePaths), s)}</span>
                <Track bar={s} ctx={ctx} />
              </li>
            ))}
            {row.moreSteps > 0 && <li className="pl-7 text-xs text-muted-foreground">{t.moreSteps(row.moreSteps)}</li>}
            {!row.steps.length && !row.moreSteps && <li className="pl-7 text-xs text-muted-foreground">{t.noSteps}</li>}
          </ul>
        )}
      </div>
      {details && (
        <div id={detailsId} hidden={!detailsOpen} className="min-w-0 rounded-md border">
          {detailsOpen && details(row)}
        </div>
      )}
    </li>
  );
}
