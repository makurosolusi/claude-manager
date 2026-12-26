// The Gantt's frame: toolbar, one scroll box (sticky headings and table), the divider of the table and the docked pane.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, X } from "lucide-react";
import type { TimelineBar } from "../../tasks/timeline.types.ts";
import { GanttBackdrop, GanttHeader } from "@/components/gantt.header.tsx";
import { StateHistory } from "@/components/gantt.history.tsx";
import { GanttSeen, ganttSeen } from "@/components/gantt.row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { takeEscape } from "@/lib/escape.ts";
import { PX_PER_DAY, xOf, type GanttUnit } from "@/lib/gantt.scale.ts";
import { clampTableWidth, defaultTableWidth, readTableWidth, saveTableWidth, TABLE_MIN_PX, tableKeyWidth } from "@/lib/gantt.table.width.ts";
import { useStable } from "@/lib/journey.timeline.client.ts";
import { Z } from "@/lib/layers.ts";
import type { Span } from "@/lib/journey.timeline.scale.ts";
import { TIMELINE_WORDS } from "@/lib/journey.timeline.words.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { taskText } from "@/lib/workspace.team.ts";

const UNITS: readonly GanttUnit[] = ["hour", "day", "week", "month"];
const DAY_MS = 86_400_000;
/** The calendar's width until the box is measured. */
const UNMEASURED_PX = 1280;
/** Where now stands when the chart opens, as a share of the calendar. */
const NOW_AT = 0.8;
/** How far Earlier and Later go, as a share of the calendar. */
const PAGE = 0.8;
/** Where a bar brought on screen by its edge arrow starts, as a share of the calendar. */
const BAR_AT = 0.2;
/** How long after scrolling stops the moment at the centre is told. */
const SETTLE_MS = 500;

const warn = (what: string) => (err: Error) => console.warn(`timeline: ${what} full screen failed: ${err.message}`);

/**
 * Full screen of the whole page, with the chart laid over it: drawers, menus and notices live on the page's body, and would
 * stay hidden if the chart alone filled the screen. The browser's own Escape leaves it.
 */
function useFullScreen(): { can: boolean; full: boolean; toggle: () => void } {
  const [can, setCan] = useState(false);
  const [full, setFull] = useState(false);
  const mine = useRef(false);
  useEffect(() => {
    setCan(!!document.fullscreenEnabled);
    const changed = () => {
      if (!document.fullscreenElement) mine.current = false;
      setFull(mine.current);
    };
    document.addEventListener("fullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      if (mine.current && document.fullscreenElement) document.exitFullscreen().catch(warn("leaving"));
    };
  }, []);
  const toggle = () => {
    if (mine.current) return void document.exitFullscreen().catch(warn("leaving"));
    mine.current = true;
    document.documentElement.requestFullscreen().catch((err: Error) => {
      mine.current = false;
      warn("entering")(err);
    });
  };
  return { can, full, toggle };
}

export interface GanttFrameProps {
  /** What the chart is called to a screen reader. */
  label: string;
  unit: GanttUnit;
  onUnit: (unit: GanttUnit) => void;
  /** The whole stretch of the calendar. When only its start moves, what is on screen stays where it is. */
  view: Span;
  /** The moment at the centre; null = today is in view. */
  at: number | null;
  /** Told once scrolling has stopped, and by Today. */
  onAt?: (at: number | null) => void;
  /** Less than a screen of calendar is left on the left. */
  onNearStart?: () => void;
  now: number;
  hidePaths: boolean | undefined;
  onOpenAll: () => void;
  onCloseAll: () => void;
  /** The lines: GanttTask, and GanttGroupRow between them in all projects. */
  children: ReactNode;
  /** Below the lines, e.g. "Show more" or a failed read. */
  footer?: ReactNode;
  /** The line whose history is docked at the bottom, with anything more under the history. */
  pane?: { bar: TimelineBar; onClose: () => void; children?: ReactNode };
  className?: string;
}

export function GanttFrame({ label, unit, onUnit, view, at, onAt, onNearStart, now, hidePaths, onOpenAll, onCloseAll, children, footer, pane, className }: GanttFrameProps) {
  const t = TIMELINE_WORDS();
  const screenful = useFullScreen();
  const scroller = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(0);
  /** The dragged width; null follows the box. */
  const [asked, setAsked] = useState<number | null>(null);
  const wantedWidth = asked ?? defaultTableWidth(box);
  const width = box ? clampTableWidth(wantedWidth, box) : wantedWidth;
  const screen = box ? Math.max(1, box - width) : UNMEASURED_PX;
  const msPerPx = DAY_MS / PX_PER_DAY[unit];
  const calendar = xOf(view.to, view.from, unit);
  /** The scroll position that shows `at` (null: now). */
  const leftOf = (moment: number | null) => xOf(moment ?? now, view.from, unit) - screen * (moment === null ? NOW_AT : 0.5);
  // Which screenful is seen: headings and grid draw that one and one each side, and nothing redraws until it changes.
  const [page, setPage] = useState(() => Math.floor(Math.max(0, leftOf(at)) / screen));
  // The same objects between draws, so the memoised headings and grid are left alone.
  const span = useMemo(() => view, [view.from, view.to]);
  const drawn = useMemo(() => ({
    from: Math.max(view.from, view.from + (page - 1) * screen * msPerPx),
    to: Math.min(view.to, view.from + (page + 3) * screen * msPerPx),
  }), [view.from, view.to, page, screen, msPerPx]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    setAsked(readTableWidth()); // storage is read after the first paint, never during render
    const measure = () => setBox(el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const wanted = useRef(true);
  const last = useRef({ unit, at, from: view.from });
  const told = useRef<number | null | undefined>(undefined);
  const place = (moment: number | null) => {
    const el = scroller.current;
    const target = moment ?? now;
    if (!el || !box || target < view.from || target > view.to) return;
    el.scrollLeft = Math.max(0, leftOf(moment));
    setPage(Math.floor(el.scrollLeft / screen));
    wanted.current = false;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const was = last.current;
    last.current = { unit, at, from: view.from };
    // A moment the chart told itself is already on screen.
    if (was.unit !== unit || (was.at !== at && at !== told.current)) wanted.current = true;
    if (wanted.current) place(at);
    else if (el && was.from !== view.from) el.scrollLeft += xOf(was.from, view.from, unit);
    // `page` counts in screens: full screen or another table width changes what a screen is, with no scroll to say so.
    if (el && box) setPage(Math.floor(el.scrollLeft / screen));
  }, [unit, at, view.from, view.to, box, screen]);

  // Esc closes the docked history. In full screen that Esc is the browser's, and leaves full screen only.
  const closePane = useStable(() => pane?.onClose());
  const docked = !!pane;
  useEffect(() => {
    if (!docked) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (!document.fullscreenElement && takeEscape(e)) closePane(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [docked]);

  const show = useStable((moment: number) => {
    // Older than the calendar reaches: asking for that moment makes it reach there, and places it.
    if (moment < view.from && onAt) {
      told.current = undefined;
      onAt(moment);
    } else scroller.current?.scrollTo({ left: Math.max(0, xOf(moment, view.from, unit) - screen * BAR_AT), behavior: "smooth" });
  });
  const [seen] = useState(() => ganttSeen(show));
  const publish = () => {
    const el = scroller.current;
    if (!el || !box) return;
    const first = view.from + (el.scrollLeft || 0) * msPerPx;
    seen.set({ from: first, to: first + screen * msPerPx });
  };
  // After every draw, and after the scroll position above was set.
  useLayoutEffect(publish);

  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);
  // Runs as of the draw that is current when it fires: since the scroll a task may have opened or the calendar grown.
  const tell = useStable(() => {
    const el = scroller.current;
    if (!el || !onAt) return;
    const first = view.from + el.scrollLeft * msPerPx;
    const next = now >= first && now <= first + screen * msPerPx ? null : Math.round(first + (screen / 2) * msPerPx);
    told.current = next;
    if (next !== at) onAt(next);
  });
  const onScroll = () => {
    const el = scroller.current!;
    setPage(Math.floor(el.scrollLeft / screen));
    publish();
    if (el.scrollLeft < screen) onNearStart?.();
    if (!onAt) return;
    clearTimeout(settle.current);
    settle.current = setTimeout(tell, SETTLE_MS);
  };
  const by = (direction: -1 | 1) => scroller.current?.scrollTo({ left: scroller.current.scrollLeft + direction * PAGE * screen, behavior: "smooth" });
  const today = () => {
    told.current = null;
    wanted.current = true;
    place(null);
    if (at !== null) onAt?.(null);
  };

  const resize = (w: number, persist: boolean) => {
    const next = clampTableWidth(w, box || UNMEASURED_PX);
    setAsked(next);
    if (persist) saveTableWidth(next);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const left = scroller.current!.getBoundingClientRect().left;
    const move = (ev: globalThis.PointerEvent) => resize(ev.clientX - left, false);
    const up = (ev: globalThis.PointerEvent) => {
      resize(ev.clientX - left, true);
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = tableKeyWidth(e.key, width);
    if (next === null) return;
    e.preventDefault();
    resize(next, true);
  };

  const tool = "max-sm:min-h-11 max-sm:min-w-11";
  return (
    // Bounded by the window too: on pages that scroll as a whole nothing above bounds the chart.
    <section aria-label={label} className={cn("flex max-h-[calc(100dvh-6rem)] min-h-0 min-w-0 flex-col rounded-md bg-card [--background:var(--card)]", className, screenful.full && cn("fixed inset-0 max-h-none rounded-none", Z.nav))}>
      <div className="flex min-w-0 flex-wrap items-center gap-1 border-b p-1">
        <div role="group" aria-label={t.scaleLabel} className="flex gap-1">
          {UNITS.map((u) => (
            <button key={u} type="button" aria-pressed={u === unit} onClick={() => onUnit(u)}
              className={cn("min-h-6 cursor-pointer rounded-md border px-2 text-xs max-sm:min-h-11 max-sm:px-3", u === unit ? SELECTED : "text-muted-foreground hover:bg-surface-hover", FOCUS)}>{t.scale[u]}</button>
          ))}
        </div>
        <Button type="button" size="xs" variant="outline" className={tool} aria-label={t.previous} title={t.previous} onClick={() => by(-1)}><ChevronLeft aria-hidden /></Button>
        <Button type="button" size="xs" variant="outline" className={tool} aria-label={t.next} title={t.next} onClick={() => by(1)}><ChevronRight aria-hidden /></Button>
        <Button type="button" size="xs" variant="outline" className={tool} onClick={today}>{REQUEST_WORDS().today}</Button>
        <Button type="button" size="xs" variant="ghost" className={cn("ml-auto", tool)} onClick={onOpenAll}>{t.openAll}</Button>
        <Button type="button" size="xs" variant="ghost" className={tool} onClick={onCloseAll}>{t.closeAll}</Button>
        {screenful.can && (
          <Button type="button" size="xs" variant="outline" className={tool} aria-label={screenful.full ? t.exitFullScreen : t.fullScreen} title={screenful.full ? t.exitFullScreen : t.fullScreen} onClick={screenful.toggle}>
            {screenful.full ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          </Button>
        )}
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="min-h-0 min-w-0 flex-1 overflow-auto">
          <div style={{ "--gantt-w": `${width}px`, "--gantt-cal": `${calendar}px` } as CSSProperties} className="flex min-h-full w-max flex-col">
            <GanttHeader view={span} drawn={drawn} unit={unit} />
            <div data-gantt-rows className="relative flex-1">
              <GanttBackdrop view={span} drawn={drawn} unit={unit} now={now} />
              {/* The grid and weekends scroll under the table column, which below the last row has nothing of its own. */}
              <div data-gantt-column aria-hidden className="pointer-events-none absolute inset-0"><div className="sticky left-0 h-full w-(--gantt-w) bg-background" /></div>
              <div className="relative"><GanttSeen.Provider value={seen}>{children}</GanttSeen.Provider></div>
            </div>
            {footer && <div className="sticky left-0 w-(--gantt-w) p-1">{footer}</div>}
          </div>
        </div>
        <div role="separator" aria-orientation="vertical" aria-label={t.resize} aria-valuemin={TABLE_MIN_PX} aria-valuenow={width} tabIndex={0} title={t.resizeHint}
          onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => { setAsked(null); saveTableWidth(null); }} style={{ left: width - 4 }}
          className={cn("absolute inset-y-0 w-2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring motion-reduce:after:transition-none", Z.sticky)} />
      </div>
      {pane && (
        // A share of the window: a percentage of the frame means nothing where only a maximum bounds the frame.
        <div data-gantt-pane className="max-h-[30dvh] min-h-0 shrink-0 overflow-auto border-t">
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-2 py-1">
            <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">T-{pane.bar.id} {taskText(pane.bar.title, hidePaths)}</h3>
            <Button type="button" size="icon-xs" variant="ghost" className={tool} aria-label={t.closePane} title={t.closePane} onClick={pane.onClose}><X aria-hidden /></Button>
          </div>
          <StateHistory bar={pane.bar} now={now} />
          {pane.children}
        </div>
      )}
    </section>
  );
}
