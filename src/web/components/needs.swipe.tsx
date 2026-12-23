import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Check, Clock } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

/** The browser's own back and forward gestures start here, at both sides of the screen: a swipe that starts there is not ours. */
export const EDGE_PX = 32;
/** From here a finger moves sideways on purpose; before it, a finger going up or down scrolls. */
export const START_PX = 12;
/** A row let go beyond this does what it shows. */
export const ACT_PX = 88;

export type Swipe = "later" | "done";
/** What a row can do; an absent one does not move that way. */
export type SwipeActs = Partial<Record<Swipe, () => void>>;

/** Which way a finger that started at `x0` means to move the row: left for Later, right for Done. Null: not a swipe of ours (yet). */
export function swipeOf(x0: number, dx: number, dy: number, width: number, acts: SwipeActs): Swipe | null {
  if (x0 < EDGE_PX || x0 > width - EDGE_PX || Math.abs(dx) < START_PX || Math.abs(dx) < 2 * Math.abs(dy)) return null;
  const way: Swipe = dx < 0 ? "later" : "done";
  return acts[way] ? way : null;
}

/** How far the row stands from its place: only the way it was taken. */
export const offsetOf = (way: Swipe, dx: number): number => (way === "later" ? Math.min(0, dx) : Math.max(0, dx));

/** Text that scrolls sideways, and fields, keep their own finger. */
const OWN = "pre,input,textarea,select";
const SAY = words({ later: "Later", done: "Done" }, { later: "Nanti", done: "Selesai" });
const SHOWN = { later: { icon: Clock, side: "right-0 justify-end" }, done: { icon: Check, side: "left-0" } } as const;

/** A row a finger can push aside. The buttons in it do the same, so it is a shortcut only and says nothing to a screen reader. */
export function SwipeRow({ acts, children }: { acts: SwipeActs; children: ReactNode }) {
  const from = useRef<{ x: number; y: number; id: number } | null>(null);
  const [at, setAt] = useState<{ way: Swipe; by: number } | null>(null);
  const down = (e: PointerEvent<HTMLDivElement>) => { from.current = e.pointerType === "touch" && e.isPrimary && !(e.target as Element).closest(OWN) ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null; };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const f = from.current;
    if (!f || f.id !== e.pointerId) return;
    const dx = e.clientX - f.x;
    const way = at?.way ?? swipeOf(f.x, dx, e.clientY - f.y, innerWidth, acts);
    if (!way) return;
    if (!at) e.currentTarget.setPointerCapture(e.pointerId); // the lift is no press of the button it began on
    setAt({ way, by: offsetOf(way, dx) });
  };
  const end = (go: boolean) => {
    from.current = null;
    if (go && at && Math.abs(at.by) >= ACT_PX) acts[at.way]?.();
    setAt(null);
  };
  const shown = at && SHOWN[at.way];
  return (
    <div data-swipe="" className={cn("relative touch-pan-y", at && "overflow-x-clip")} onPointerDown={down} onPointerMove={move} onPointerUp={() => end(true)} onPointerCancel={() => end(false)}>
      {shown && (
        <span aria-hidden className={cn("absolute inset-y-0 flex items-center gap-1.5 text-sm font-medium", shown.side, Math.abs(at.by) >= ACT_PX ? "text-foreground" : "text-muted-foreground")}>
          <shown.icon className="size-4" />{SAY()[at.way]}
        </span>
      )}
      <div className={at ? "relative bg-card" : "motion-safe:transition-transform"} style={at ? { transform: `translateX(${at.by}px)` } : undefined}>{children}</div>
    </div>
  );
}
