// What one Gantt bar shows, from what was recorded (docs/plans/gantt-timeline.md, Decisions). Pure.

import type { TimelineBar } from "../../tasks/timeline.types.ts";
import type { Span } from "./journey.timeline.scale.ts";

export interface BarShape {
  askedAt: number;
  /** The first moment it was seen working or being checked; null = none recorded. */
  workFrom: number | null;
  end: number;
  /** Not finished: `end` is now. */
  open: boolean;
  /**
   * Whether `workFrom` can be told. False: closed with no recorded work, or open with none and part of its past unknown.
   * True with `workFrom` null: open and never started.
   */
  recorded: boolean;
}

export function shapeOf(bar: TimelineBar, now: number): BarShape {
  const workFrom = bar.pieces.find((p) => p.state === "working" || p.state === "checking")?.from ?? null;
  const open = bar.closedAt === null;
  return {
    askedAt: bar.askedAt, workFrom, end: bar.closedAt ?? now, open,
    recorded: workFrom !== null || (open && !bar.pieces.some((p) => p.state === "unknown")),
  };
}

/** Whole percent, rounded down so unfinished work never reads 100; null without steps. */
export function percentOf({ progress }: TimelineBar): number | null {
  return progress?.total ? Math.floor((progress.done / progress.total) * 100) : null;
}

/** Which edge of the view the whole bar lies beyond, or null when some of it is inside. */
export function sideOf(s: BarShape, view: Span): "left" | "right" | null {
  return s.end <= view.from ? "left" : s.askedAt >= view.to ? "right" : null;
}
