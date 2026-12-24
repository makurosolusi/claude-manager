// The state history of one request, step or task over its own life: coloured stretches, marks and what they mean.
import type { TimelineBar, TimelineMark, TimelineState } from "../../tasks/timeline.types.ts";
import { AlarmClock, Archive, Ban, Check, ChevronsRight, CircleHelp, Clock, Flag, Gavel, Hand, Inbox, OctagonAlert, Pause, Play, Search, Undo2, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { percent, type Span } from "@/lib/journey.timeline.scale.ts";
import { barStateWord, barText, markText, TIMELINE_WORDS, timelineStateWord, timelineTone } from "@/lib/journey.timeline.words.ts";

export const STATE_ICON: Record<TimelineState, LucideIcon> = {
  working: Play, waiting: Hand, done: Check, stuck: OctagonAlert, paused: Pause, next: ChevronsRight, received: Inbox,
  checking: Search, cancelled: Ban, later: Clock, kept: Archive, unknown: CircleHelp,
};
export const MARK_ICON: Record<TimelineMark["kind"], LucideIcon> = { sent_back: Undo2, put_off: AlarmClock, decision: Gavel, finished: Flag, cancelled: X };

/** The pieces of a bar that fall in the span, as percents of it. */
export function drawn(bar: TimelineBar, { span, now }: { span: Span; now: number }) {
  return bar.pieces
    .filter((p) => p.from < span.to && (p.to ?? now) > span.from)
    .map((p) => ({ state: p.state, from: p.from, left: percent(p.from, span), width: percent(p.to ?? now, span) - percent(p.from, span) }));
}

/** How a closed bar ended. `records` tells the mark of this closing from that of an earlier one, which work followed. */
export function closingOf(bar: TimelineBar) {
  const { state, closedAt: at } = bar;
  if (at === null || (state !== "done" && state !== "cancelled")) return null;
  const kind = state === "done" ? ("finished" as const) : ("cancelled" as const);
  const lastFrom = bar.pieces.at(-1)?.from ?? -Infinity;
  return { state, kind, at, records: (m: TimelineMark) => m.kind === kind && m.at > lastFrom };
}

/** The state now, in words. */
export function StateLine({ bar }: { bar: TimelineBar }) {
  const { state } = bar;
  const Icon = STATE_ICON[state];
  return (
    <span data-state={state} className={cn("flex max-w-full min-w-0 items-center gap-1 text-[11px] font-normal", TONE_CLASSES[timelineTone(state)].text)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{barStateWord(bar)}</span>
    </span>
  );
}

function Track({ bar, span, now }: { bar: TimelineBar; span: Span; now: number }) {
  const closing = closingOf(bar);
  const Cap = closing && STATE_ICON[closing.state];
  return (
    <div aria-hidden className="flex min-w-0 items-center gap-1">
      <div className="relative h-6 min-w-0 flex-1 rounded bg-muted/40">
        {drawn(bar, { span, now }).map((p) => {
          const Icon = STATE_ICON[p.state];
          const word = timelineStateWord(p.state);
          return (
            <span key={p.from} data-piece={p.state} title={word} style={{ left: `${p.left}%`, width: `${p.width}%` }}
              className={cn("@container absolute inset-y-0 flex min-w-0.5 items-center justify-center gap-1 overflow-hidden rounded border text-[11px]",
                p.state === "unknown" && "border-dashed", TONE_CLASSES[timelineTone(p.state)].badge)}>
              <Icon className="hidden size-3 shrink-0 @min-[0.75rem]:block" />
              <span className="hidden truncate @min-[5rem]:block">{word}</span>
            </span>
          );
        })}
        {bar.marks.filter((m) => !closing?.records(m)).map((m) => {
          const Icon = MARK_ICON[m.kind];
          return (
            <span key={`${m.kind}:${m.at}`} title={markText(m)} style={{ left: `${percent(m.at, span)}%` }} className="absolute -top-1 -translate-x-1/2 rounded-full border bg-background p-px text-foreground">
              <Icon className="size-2.5" />
            </span>
          );
        })}
      </div>
      {closing && Cap && (
        <span data-cap={closing.state} title={markText(closing)} className={cn("flex h-6 w-4 shrink-0 items-center justify-center rounded border", TONE_CLASSES[timelineTone(closing.state)].badge)}>
          <Cap className="size-3 shrink-0" />
        </span>
      )}
    </div>
  );
}

export function StateHistory({ bar, now }: { bar: TimelineBar; now: number }) {
  const t = TIMELINE_WORDS();
  // A bar asked and closed in the same moment still needs a span to divide by.
  const span = { from: bar.askedAt, to: Math.max(bar.closedAt ?? now, bar.askedAt + 1) };
  const states = [...new Set(bar.pieces.map((p) => p.state))];
  return (
    <section aria-label={t.history} className="flex min-w-0 flex-col gap-1.5 p-2 text-xs">
      <span className="sr-only">{barText("", bar).replace(/^\. /, "")}</span>
      <Track bar={bar} span={span} now={now} />
      <ul aria-label={t.legend} className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
        {states.map((state) => {
          const Icon = STATE_ICON[state];
          return (
            <li key={state} className={cn("flex items-center gap-1", TONE_CLASSES[timelineTone(state)].text)}>
              <Icon aria-hidden className="size-3 shrink-0" />{timelineStateWord(state)}
            </li>
          );
        })}
        {bar.marks.map((m) => {
          const Icon = MARK_ICON[m.kind];
          return <li key={`${m.kind}:${m.at}`} className="flex items-center gap-1 text-muted-foreground"><Icon aria-hidden className="size-3 shrink-0" />{markText(m)}</li>;
        })}
      </ul>
    </section>
  );
}
