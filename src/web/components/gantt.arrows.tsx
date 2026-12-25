// The "waits for" lines of one group of Gantt lines: an elbow from the end of the awaited bar to the start of the waiting one.
// The svg and its mask come first, beside the rows they join, so every row (bar and sticky table) paints over them.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TimelineBar } from "../../tasks/timeline.types.ts";
import { cn } from "@/lib/cn.ts";
import { shapeOf } from "@/lib/gantt.bar.ts";
import { xOf, type GanttUnit } from "@/lib/gantt.scale.ts";

/** How far a line runs out of a bar, and into one, before it turns. */
const STUB_PX = 6;
/** From a row's middle to where a line that has to run back does so: just inside its edge, off the 1 px line between rows. */
const BACK_PX = 16;

interface ArrowsProps {
  /** Every line that may be drawn; one without a row on the chart gets nothing. */
  bars: readonly TimelineBar[];
  now: number;
  /** The first moment of the calendar. */
  from: number;
  unit: GanttUnit;
}

/** `quiet`: nothing is waiting any more, as the awaited task is done or the waiting one is closed. `back`: it has to run back. */
export interface Arrow { key: string; ends: [number, number]; line: string; head: string; quiet: boolean; back: boolean }

/** `middles`: how far down each drawn row's middle is. Each pair is looked at once, so a loop of waits is just two lines. */
export function arrowsOf({ bars, now, from, unit }: ArrowsProps, middles: ReadonlyMap<number, number>): Arrow[] {
  const byId = new Map(bars.map((b) => [b.id, b]));
  return bars.flatMap((bar) => (bar.waitsFor ?? []).flatMap((id) => {
    const before = byId.get(id);
    const y1 = middles.get(id);
    const y2 = middles.get(bar.id);
    if (!before || y1 === undefined || y2 === undefined) return [];
    const shape = shapeOf(bar, now);
    const x1 = xOf(shapeOf(before, now).end, from, unit);
    const x2 = xOf(shape.recorded && shape.workFrom !== null ? shape.workFrom : shape.askedAt, from, unit);
    const out = x1 + STUB_PX;
    const back = x2 - x1 < 2 * STUB_PX;
    const turn = !back
      ? `H ${out} V ${y2}`
      : `H ${out} V ${y2 > y1 ? y2 - BACK_PX : y2 + BACK_PX} H ${x2 - STUB_PX} V ${y2}`;
    return [{ key: `${id}-${bar.id}`, ends: [id, bar.id], line: `M ${x1} ${y1} ${turn} H ${x2}`, head: `M ${x2} ${y2} l -5 -3 v 6 z`, quiet: before.status === "done" || bar.closedAt !== null, back }];
  }));
}

/** The row under the pointer, else the one holding keyboard focus. Heard on the group, so no row draws again. */
function usePickedRow(layer: { current: SVGSVGElement | null }, drawn: boolean): number | null {
  const [over, setOver] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  useEffect(() => {
    const group = layer.current?.parentNode;
    if (!group) return;
    const rowOf = (e: Event) => {
      const id = (e.target as Element).closest("[data-gantt-row]")?.getAttribute("data-gantt-row");
      return id ? Number(id) : null;
    };
    const heard: Record<string, (e: Event) => void> = {
      pointerover: (e) => setOver(rowOf(e)),
      pointerleave: () => setOver(null),
      // A mouse press focuses too; only focus the browser shows counts.
      focusin: (e) => setFocused((e.target as Element).matches(":focus-visible") ? rowOf(e) : null),
      focusout: () => setFocused(null),
    };
    for (const [type, hear] of Object.entries(heard)) group.addEventListener(type, hear);
    return () => { for (const [type, hear] of Object.entries(heard)) group.removeEventListener(type, hear); };
  }, [layer, drawn]);
  return over ?? focused;
}

export function GanttArrows(props: ArrowsProps) {
  const linked = props.bars.some((b) => b.waitsFor?.length);
  const svg = useRef<SVGSVGElement>(null);
  const [measured, setMeasured] = useState("[]");
  // After every draw: rows open, close, load and are filtered, and note lines stand between them.
  useLayoutEffect(() => {
    const rows = (svg.current?.parentNode as HTMLElement | null | undefined)?.querySelectorAll<HTMLElement>("[data-gantt-row]");
    if (rows) setMeasured(JSON.stringify([...rows].map((r) => [Number(r.getAttribute("data-gantt-row")), r.offsetTop + r.offsetHeight / 2])));
  });
  const picked = usePickedRow(svg, linked);
  if (!linked) return null;
  const arrows = arrowsOf(props, new Map(JSON.parse(measured) as [number, number][]));
  const own = (a: Arrow) => picked !== null && a.ends.includes(picked);
  // A row without lines of its own fades nothing.
  const some = arrows.some(own);
  return (
    <>
      <svg ref={svg} data-gantt-arrows aria-hidden className="pointer-events-none absolute top-0 left-(--gantt-w) h-full w-(--gantt-cal)">
        {arrows.map((a) => {
          const mine = own(a);
          const faded = some && !mine;
          // A run-back line crosses the whole calendar: it stays in the background until its row is picked.
          const behind = a.back && !mine;
          return (
            <g key={a.key} data-arrow={a.key} data-quiet={a.quiet || undefined} data-own={mine || undefined} data-faded={faded || undefined}
              className={cn("motion-safe:transition-opacity", mine ? "text-foreground" : a.quiet || behind ? "text-muted-foreground/45" : "text-foreground/75", faded && "opacity-20")}>
              <path d={a.line} fill="none" stroke="currentColor" strokeWidth={mine ? 2 : a.quiet || behind ? 1 : 1.5} strokeDasharray={behind ? "4 3" : undefined} />
              <path d={a.head} fill="currentColor" />
            </g>
          );
        })}
      </svg>
      {/* Lines scrolled under the table would show through the 1 px gaps between its cells: this covers them there. */}
      <div data-gantt-arrows-mask aria-hidden className="pointer-events-none absolute inset-0">
        <div className="sticky left-0 h-full w-(--gantt-w) bg-background" />
      </div>
    </>
  );
}
