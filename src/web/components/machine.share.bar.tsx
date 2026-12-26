// One bar over a whole (RAM, a disk): touching segments, free space as the plain track, linked to its legend rows.
import { createContext, useContext, useState, type ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";

/** Identity colours of shares, in order; the chart tokens follow the theme and never mean a status. */
export const SHARE_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"] as const;

/** Diagonal stripes in the card colour, so they read over every segment colour in both themes. */
const STRIPES = "repeating-linear-gradient(135deg, var(--card) 0 2px, transparent 2px 5px)";
const MIN_SEGMENT_PX = 3;

interface Highlight { active: string | null; setActive: (id: string | null) => void }
const HighlightContext = createContext<Highlight>({ active: null, setActive: () => {} });

/** Wrap a ShareBar and its legend, so pointing at or focusing one lights the other. */
export function ShareHighlightProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<string | null>(null);
  return <HighlightContext.Provider value={{ active, setActive }}>{children}</HighlightContext.Provider>;
}

/** For a legend row of share `id`: whether it is lit, and the handlers to spread on it. */
export function useShareHighlight(id: string) {
  const { active, setActive } = useContext(HighlightContext);
  const on = () => setActive(id);
  const off = () => setActive(null);
  return { active: active === id, props: { onPointerEnter: on, onPointerLeave: off, onFocus: on, onBlur: off } };
}

export const LegendDot = ({ color }: { color: string }) => <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />;

export interface SharePart { id: string; label: string; pct: number; color: string; text: string }

interface ShareBarProps {
  label: string;
  /** The used shares, in percent of the whole; what is left stays as the plain track. */
  parts: SharePart[];
  /** A striped stretch ending where the segment `after` ends (default: the last one). */
  striped?: { pct: number; label: string; after?: string };
  onPick?: (id: string) => void;
}

function Segment({ part, dim, onPick }: { part: SharePart; dim: boolean; onPick?: (id: string) => void }) {
  const { props } = useShareHighlight(part.id);
  const name = `${part.label}, ${part.text}`;
  const fill = cn("block size-full focus-ring-inset motion-safe:transition-opacity", dim && "opacity-40");
  return (
    <span className="flex h-full first:overflow-hidden first:rounded-l-full" style={{ width: `${part.pct}%`, minWidth: MIN_SEGMENT_PX }} data-share={part.id} {...props}>
      <Tooltip content={<>{part.label} · <span className="tabular-nums">{part.text}</span></>} focusable={!onPick} className="size-full rounded-none">
        {onPick
          ? <button type="button" aria-label={name} onClick={() => onPick(part.id)} className={cn(fill, "cursor-pointer")} style={{ backgroundColor: part.color }} />
          : <span role="img" aria-label={name} className={fill} style={{ backgroundColor: part.color }} />}
      </Tooltip>
    </span>
  );
}

export function ShareBar({ label, parts, striped, onPick }: ShareBarProps) {
  const { active } = useContext(HighlightContext);
  const shown = parts.filter((p) => p.pct > 0);
  const found = shown.findIndex((p) => p.id === striped?.after);
  const end = Math.min(100, shown.slice(0, found < 0 ? shown.length : found + 1).reduce((s, p) => s + p.pct, 0));
  const stripe = striped && striped.pct > 0 ? Math.min(striped.pct, end) : 0;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div role="group" aria-label={label} className="relative flex h-3.5 w-full gap-px rounded-full bg-muted">
        {shown.map((p) => <Segment key={p.id} part={p} dim={active !== null && active !== p.id && shown.some((o) => o.id === active)} onPick={onPick} />)}
        {stripe > 0 && <span aria-hidden data-striped className="pointer-events-none absolute inset-y-0" style={{ left: `${end - stripe}%`, width: `${stripe}%`, backgroundImage: STRIPES }} />}
      </div>
      {stripe > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className="size-2.5 shrink-0 rounded-sm bg-muted-foreground" style={{ backgroundImage: STRIPES }} />
          {striped!.label}
        </p>
      )}
    </div>
  );
}
