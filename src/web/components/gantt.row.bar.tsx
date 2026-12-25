// The calendar side of one Gantt row. Mouse only and hidden from screen readers: the row's name says the same.
import type { TimelineBar } from "../../tasks/timeline.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { percentOf, shapeOf } from "@/lib/gantt.bar.ts";
import { xOf, type GanttUnit } from "@/lib/gantt.scale.ts";
import { barText, markText, TIMELINE_WORDS, timelineTone } from "@/lib/journey.timeline.words.ts";

/** A short bar stays visible, and can still be pressed. */
const MIN_BAR_PX = 8;
const MIN_HIT_PX = 24;
/** Room the name takes left of its bar; with less, it stands after the bar. */
const NAME_PX = 200;
const GAP_PX = 6;
/** A waiting line that runs back turns just left of the bar, so the name stands further off. */
const WAITING_GAP_PX = 12;

interface GanttBarProps {
  bar: TimelineBar;
  /** The title, already masked. */
  name: string;
  now: number;
  /** The first moment of the calendar. */
  from: number;
  unit: GanttUnit;
  onOpen?: (bar: TimelineBar) => void;
}

export function GanttBar({ bar, name, now, from, unit, onOpen }: GanttBarProps) {
  const t = TIMELINE_WORDS();
  const shape = shapeOf(bar, now);
  const percent = percentOf(bar);
  const x = (ms: number) => xOf(ms, from, unit);
  const asked = x(shape.askedAt);
  const end = x(shape.end);
  const work = shape.recorded && shape.workFrom !== null ? x(shape.workFrom) : null;
  const unrecorded = !shape.recorded && !shape.open;
  const start = work ?? (unrecorded ? asked : null);
  const width = start === null ? 0 : Math.max(MIN_BAR_PX, end - start);
  const right = start === null ? end : start + width;
  const lineTo = unrecorded ? asked : (work ?? end);
  const nameGap = bar.waitsFor?.length ? WAITING_GAP_PX : GAP_PX;
  const nameLeft = asked >= NAME_PX + nameGap;
  const tone = TONE_CLASSES[timelineTone(bar.state)];
  const said = barText(name, bar);
  const title = unrecorded ? `${t.startUnknown}. ${said}` : said;
  const label = <span data-label className="truncate">{name}</span>;
  return (
    <div aria-hidden className="relative h-full w-(--gantt-cal) shrink-0 text-[11px] whitespace-nowrap">
      {nameLeft && <span style={{ left: asked - nameGap - NAME_PX, width: NAME_PX }} className="absolute inset-y-0 flex items-center justify-end">{label}</span>}
      <span data-hit title={title} onClick={onOpen && (() => onOpen(bar))} style={{ left: asked, width: Math.max(MIN_HIT_PX, right - asked) }}
        className={cn("absolute inset-y-1.5", onOpen && "cursor-pointer")} />
      {lineTo > asked && <span data-line style={{ left: asked, width: lineTo - asked }} className="pointer-events-none absolute top-1/2 h-px bg-muted-foreground/60" />}
      {start !== null && (
        <span data-block={unrecorded ? "unrecorded" : percent === null ? "solid" : "split"} data-open={shape.open || undefined} style={{ left: start, width }}
          className={cn("pointer-events-none absolute inset-y-2.5 overflow-hidden rounded",
            unrecorded ? "border border-dashed border-muted-foreground" : percent === null ? tone.dot : cn("border", tone.badge),
            bar.state === "unknown" && "border border-dashed",
            shape.open && "rounded-r-none border-r-0 [mask-image:linear-gradient(to_right,#000_80%,transparent)]")}>
          {!unrecorded && percent !== null && <span data-done style={{ width: `${percent}%` }} className={cn("absolute inset-y-0 left-0", tone.dot)} />}
        </span>
      )}
      {bar.marks.filter((m) => m.kind === "decision" && m.at >= from).map((m) => (
        <span key={m.at} data-decision title={markText(m)} style={{ left: x(m.at) }} className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-foreground bg-background" />
      ))}
      <span style={{ left: right + GAP_PX }} className="pointer-events-none absolute inset-y-0 flex items-center gap-1">
        {bar.who && <span title={bar.who.role} className="pointer-events-auto flex"><AgentAvatar role={bar.who.role} size={20} decorative /></span>}
        {percent !== null && <span data-percent className="text-muted-foreground tabular-nums">{percent}%</span>}
        {!nameLeft && <span className="flex max-w-60">{label}</span>}
      </span>
    </div>
  );
}
