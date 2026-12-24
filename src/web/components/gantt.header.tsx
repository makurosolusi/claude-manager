// The Gantt's column headings and date bands, and the one layer behind the rows: weekends, lines and the today line.
import { memo } from "react";
import { cn } from "@/lib/cn.ts";
import { bandsOf, weekendsIn, xOf, type GanttUnit } from "@/lib/gantt.scale.ts";
import type { Span } from "@/lib/journey.timeline.scale.ts";
import { TIMELINE_WORDS } from "@/lib/journey.timeline.words.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { timeZone } from "@/lib/requests.store.ts";

/**
 * The table's columns, shared by the headings and the rows. The table is a size container: as it narrows, who goes first,
 * then status, end and start.
 */
export const GANTT_COLUMNS = {
  table: cn("@container sticky left-0 z-10 w-(--gantt-w) shrink-0 border-r bg-background"),
  line: "flex h-full min-w-0 items-center gap-1 px-1",
  arrow: "w-6 shrink-0",
  no: "w-12 shrink-0 truncate",
  name: "flex min-w-0 flex-1 items-center gap-1",
  start: "hidden w-14 shrink-0 truncate @min-[21rem]:block",
  end: "hidden w-14 shrink-0 truncate @min-[25rem]:block",
  status: "hidden w-22 min-w-0 shrink-0 @min-[30rem]:flex",
  who: "hidden w-20 min-w-0 shrink-0 items-center gap-1 @min-[35rem]:flex",
} as const;

interface LayerProps {
  /** The whole calendar. */
  view: Span;
  /** The part of it that is drawn: what is seen plus a screen each side. */
  drawn: Span;
  unit: GanttUnit;
}

/** Where a stretch lies on the calendar, cut to it. */
const place = (s: Span, view: Span, unit: GanttUnit) => {
  const left = xOf(Math.max(s.from, view.from), view.from, unit);
  return { left, width: xOf(Math.min(s.to, view.to), view.from, unit) - left };
};

export const GanttHeader = memo(function GanttHeader({ view, drawn, unit }: LayerProps) {
  const t = TIMELINE_WORDS();
  const C = GANTT_COLUMNS;
  const rows = bandsOf(drawn, unit, timeZone(), REQUEST_WORDS().locale);
  return (
    <div data-gantt-header className="sticky top-0 z-20 flex border-b bg-background text-[11px] text-muted-foreground">
      <div className={cn(C.table, "z-20")}>
        <div className={cn(C.line, "items-end pb-1 font-medium")}>
          <span className={C.arrow} />
          <span className={C.no}>{t.columns.no}</span>
          <span className={C.name}>{t.columns.name}</span>
          <span className={C.start}>{t.columns.start}</span>
          <span className={C.end}>{t.columns.end}</span>
          <span className={C.status}>{t.columns.status}</span>
          <span className={C.who}>{t.columns.who}</span>
        </div>
      </div>
      <div className="w-(--gantt-cal) shrink-0">
        {rows.map((bands, i) => (
          <div key={i} className="relative h-5 border-b last:border-b-0">
            {bands.filter((b) => b.to > view.from && b.from < view.to).map((b) => (
              <span key={b.from} data-band style={place(b, view, unit)} className="absolute inset-y-0 overflow-clip border-l whitespace-nowrap">
                {/* A long cell keeps its label in sight beside the table. */}
                <span className="sticky left-(--gantt-w) inline-block px-1 leading-5">{b.label}</span>
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
});

/** Drawn once for the whole chart, never per row. */
export const GanttBackdrop = memo(function GanttBackdrop({ view, drawn, unit, now }: LayerProps & { now: number }) {
  const tz = timeZone();
  const lines = bandsOf(drawn, unit, tz, REQUEST_WORDS().locale).at(-1)!;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-y-0 left-(--gantt-w) w-(--gantt-cal)">
      {weekendsIn(drawn, tz).filter((w) => w.to > view.from && w.from < view.to).map((w) => (
        <span key={w.from} data-weekend style={place(w, view, unit)} className="absolute inset-y-0 bg-muted/50" />
      ))}
      {lines.filter((l) => l.from >= view.from && l.from < view.to).map((l) => (
        <span key={l.from} style={{ left: xOf(l.from, view.from, unit) }} className="absolute inset-y-0 w-px bg-border/60" />
      ))}
      {now >= view.from && now <= view.to && (
        <span data-today title={REQUEST_WORDS().today} style={{ left: xOf(now, view.from, unit) }} className="pointer-events-auto absolute inset-y-0 w-0.5 bg-primary" />
      )}
    </div>
  );
});
