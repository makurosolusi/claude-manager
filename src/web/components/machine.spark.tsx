// The 24 h line under a gauge: pointing at it, or arrowing along it, reads out the time and value.
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Line } from "@/lib/machine.judge.ts";
import { clockText } from "@/lib/machine.head.words.ts";

const W = 100;
const H = 24;

/** Polyline points per unbroken run: a missing sample breaks the line. `level` maps a value to 0 (bottom) … 1 (top). */
export function runsOf(line: Line, level: (value: number) => number): string[] {
  const first = line.points[0]!.at;
  const span = line.points.at(-1)!.at - first || 1;
  const runs: string[][] = [[]];
  for (const p of line.points) {
    if (p.value === null) runs.push([]);
    else runs.at(-1)!.push(`${(((p.at - first) / span) * W).toFixed(2)},${(H - Math.min(1, Math.max(0, level(p.value))) * H).toFixed(2)}`);
  }
  // A lone sample still shows as a dot-long stroke.
  return runs.filter((r) => r.length).map((r) => (r.length === 1 ? `${r[0]} ${r[0]}` : r.join(" ")));
}

interface Props {
  line: Line; level: (value: number) => number; label: string;
  /** The words under the line while nothing is pointed at. */
  summary: string;
  /** The words for one sample. */
  text: (time: string, value: number) => string;
}

export function MachineSpark({ line, level, label, summary, text }: Props) {
  const read = line.points.flatMap((p) => (p.value === null ? [] : [{ at: p.at, value: p.value }]));
  const [at, setAt] = useState<number | null>(null);
  const picked = at === null ? null : read[Math.min(at, read.length - 1)]!;
  const first = line.points[0]!.at;
  const span = line.points.at(-1)!.at - first || 1;
  const say = (p: { at: number; value: number }) => text(clockText(p.at), p.value);

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = first + ((e.clientX - box.left) / box.width) * span;
    setAt(read.reduce((best, p, i) => (Math.abs(p.at - t) < Math.abs(read[best]!.at - t) ? i : best), 0));
  };
  const key = (e: KeyboardEvent) => {
    const last = read.length - 1;
    const from = at ?? last;
    const to = e.key === "ArrowLeft" ? from - 1 : e.key === "ArrowRight" ? from + 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null) return;
    e.preventDefault();
    setAt(Math.min(last, Math.max(0, to)));
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={read.length - 1} aria-valuenow={at ?? read.length - 1}
        aria-valuetext={say(picked ?? read.at(-1)!)} onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}
        className="relative h-11 cursor-crosshair touch-pan-y rounded-md focus-ring">
        <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="size-full overflow-visible text-chart-1">
          {runsOf(line, level).map((points) => <polyline key={points} points={points} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
        </svg>
        {picked && <span aria-hidden className="absolute inset-y-0 w-px bg-border" style={{ left: `${((picked.at - first) / span) * W}%` }} />}
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">{picked ? say(picked) : summary}</p>
    </div>
  );
}
