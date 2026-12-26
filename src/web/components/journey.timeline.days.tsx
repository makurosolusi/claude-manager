// The timeline on a narrow screen: under each day what changed that day, newest day first. No bars, no sideways scrolling.
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { TimelineBar, TimelineRow } from "../../tasks/timeline.types.ts";
import { closingOf, STATE_ICON, StateLine } from "@/components/gantt.history.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { dayStart, daysIn, type Span } from "@/lib/journey.timeline.scale.ts";
import { barStateWord, longDay, shortDay, TIMELINE_WORDS, timelineStateWord, timeOf, waitsText } from "@/lib/journey.timeline.words.ts";
import { timeZone } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";

export interface TimelineContext {
  span: Span;
  now: number;
  hidePaths: boolean | undefined;
  renderDetails?: (row: TimelineRow) => ReactNode;
  onAskFor?: (row: TimelineRow) => (() => void) | undefined;
  onOpen?: (bar: TimelineBar) => void;
}

/** `current`: this change's words are the row's status now, so its line is the card's status and it is said once. */
interface Change { at: number; text: string; icon?: keyof typeof STATE_ICON; current?: boolean }

const LINES_SHOWN = 4;

/** At most LINES_SHOWN lines: all that matter, then the newest state changes (those carry an icon), still in time order. */
function short(lines: Change[]): Change[] {
  const room = Math.max(0, LINES_SHOWN - lines.filter((c) => !c.icon).length);
  const newest = new Set(room ? lines.filter((c) => c.icon).slice(-room) : []);
  return lines.filter((c) => !c.icon || newest.has(c));
}

/** What happened to a row from `from` up to `to`, in time order. A state that only carried over is not a change. */
function changes(row: TimelineRow, from: number, to: number): Change[] {
  const t = TIMELINE_WORDS();
  const closing = closingOf(row);
  const last = row.pieces.at(-1);
  const status = barStateWord(row);
  const all: Change[] = [
    // A closing the history has no mark for still says when it happened.
    ...(closing && !row.marks.some(closing.records) ? [{ at: closing.at, text: t.marks[closing.kind], current: t.marks[closing.kind] === status }] : []),
    { at: row.askedAt, text: t.asked },
    ...row.pieces.map((p) => ({ at: p.from, text: timelineStateWord(p.state), icon: p.state, current: p === last && timelineStateWord(p.state) === status })),
    ...row.marks.map((m) => ({ at: m.at, text: t.marks[m.kind], current: !!closing?.records(m) && t.marks[m.kind] === status })),
  ];
  return all.filter((c) => c.at >= from && c.at < to).sort((a, b) => a.at - b.at);
}

function Entry({ row, lines, note, ctx }: { row: TimelineRow; lines: Change[]; note?: string; ctx: TimelineContext }) {
  const t = TIMELINE_WORDS();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const brief = short(lines);
  const left = lines.length - brief.length;
  const fold = all ? t.fewerChanges : t.moreChanges(left);
  const name = taskText(row.title, ctx.hidePaths);
  const onAsk = ctx.onAskFor?.(row);
  const waits = waitsText(row);
  return (
    <li className="flex min-w-0 flex-col border-t first:border-t-0">
      <div className="flex min-w-0 items-start">
        {ctx.onOpen && (
          <button type="button" aria-label={t.steps(name)} aria-expanded={open} onClick={() => setOpen(!open)} className={cn("flex size-11 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-surface-hover", FOCUS)}>
            <ChevronRight aria-hidden className={cn("size-4 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          </button>
        )}
        <button type="button" aria-expanded={ctx.onOpen ? undefined : open} onClick={() => (ctx.onOpen ? ctx.onOpen(row) : setOpen(!open))} className={cn("flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 rounded-md px-1 py-1.5 text-left hover:bg-surface-hover", FOCUS)}>
          <span className="line-clamp-2 max-w-full text-sm font-medium break-words">{name}</span>
          {!(all ? lines : brief).some((c) => c.current) && <StateLine bar={row} />}
          {waits && <span className="text-xs text-muted-foreground">{waits}</span>}
          {note && <span className="text-xs text-muted-foreground">{note}</span>}
          {(all ? lines : brief).map((c) => {
            const Icon = c.icon && STATE_ICON[c.icon];
            return (
              <span key={`${c.at}:${c.text}`} className="flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
                <span className="tabular-nums">{timeOf(c.at)}</span>
                {c.current ? <StateLine bar={row} /> : <>
                  {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
                  <span className="min-w-0 break-words">{c.text}</span>
                </>}
              </span>
            );
          })}
        </button>
      </div>
      {left > 0 && <Button type="button" size="xs" variant="ghost" className={cn("h-11 self-start text-muted-foreground", ctx.onOpen && "ml-11")} aria-expanded={all} aria-label={t.changesOf(fold, name)} onClick={() => setAll(!all)}>{fold}</Button>}
      {open && (
        <div className="flex min-w-0 flex-col gap-1 px-1 pb-1.5">
          <ul className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
            {row.steps.map((s) => <li key={s.id} className="break-words">{taskText(s.title, ctx.hidePaths)} · {barStateWord(s)} · {shortDay(s.askedAt)} {timeOf(s.askedAt)}{s.waitingOn && ` · ${waitsText(s)}`}</li>)}
            {row.moreSteps > 0 && <li>{t.moreSteps(row.moreSteps)}</li>}
            {!row.steps.length && !row.moreSteps && <li>{t.noSteps}</li>}
          </ul>
          {onAsk && <Button type="button" size="xs" variant="outline" className="h-11 self-start" aria-label={REQUEST_WORDS().askAbout(name)} onClick={() => { pickTask(row.id, row.title); onAsk(); }}>{REQUEST_WORDS().ask}</Button>}
          {!ctx.onOpen && ctx.renderDetails && <div className="min-w-0 rounded-md bg-foreground/[0.04]">{ctx.renderDetails(row)}</div>}
        </div>
      )}
    </li>
  );
}

export function TimelineDays({ rows, ctx }: { rows: readonly TimelineRow[]; ctx: TimelineContext }) {
  const tz = timeZone();
  const days = daysIn(ctx.span, tz).reverse()
    .map((day) => ({ day, entries: rows.map((row) => ({ row, lines: changes(row, day, dayStart(day, tz, 1)) })).filter((e) => e.lines.length) }))
    .filter((d) => d.entries.length);
  const seen = new Set(days.flatMap((d) => d.entries.map((e) => e.row.id)));
  // Unfinished work is always there, also when nothing happened to it in this stretch.
  const quiet = rows.filter((r) => !seen.has(r.id));
  return (
    // `data-requests`: the rows in the order shown, for the window's Previous and Next.
    <div data-timeline="days" data-requests={[...quiet, ...days.flatMap((d) => d.entries.map((e) => e.row))].map((r) => r.id).join()} className="flex min-w-0 flex-col gap-3">
      {quiet.length > 0 && (
        <section className="min-w-0">
          <h3 className="text-xs font-semibold text-muted-foreground">{TIMELINE_WORDS().unchanged}</h3>
          <ul>{quiet.map((row) => <Entry key={row.id} row={row} lines={[]} note={TIMELINE_WORDS().startedOn(shortDay(row.askedAt))} ctx={ctx} />)}</ul>
        </section>
      )}
      {days.map(({ day, entries }) => (
        <section key={day} className="min-w-0">
          <h3 className="text-xs font-semibold text-muted-foreground">{longDay(day)}</h3>
          <ul>{entries.map(({ row, lines }) => <Entry key={row.id} row={row} lines={lines} ctx={ctx} />)}</ul>
        </section>
      ))}
    </div>
  );
}
