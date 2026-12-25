// One 36 px line of the Gantt: its cells in the table and its bar in the calendar. A request or task comes with its steps
// indented under it; in all projects a group line heads each project.
import { createContext, memo, useContext, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronRight } from "lucide-react";
import type { TimelineBar, TimelineRow } from "../../tasks/timeline.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { GanttBar } from "@/components/gantt.row.bar.tsx";
import { GANTT_COLUMNS } from "@/components/gantt.header.tsx";
import { STATE_ICON, StateLine } from "@/components/gantt.history.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { shapeOf, sideOf } from "@/lib/gantt.bar.ts";
import type { GanttUnit } from "@/lib/gantt.scale.ts";
import type { Span } from "@/lib/journey.timeline.scale.ts";
import { Z } from "@/lib/layers.ts";
import { barStateWord, barText, longDay, shortDay, TIMELINE_WORDS, timelineTone, timeOf } from "@/lib/journey.timeline.words.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { currentLang, type Lang } from "../../lang/lang.ts";

const LINE = "relative flex h-9 border-b [contain-intrinsic-height:36px] [content-visibility:auto]";
/** Words in a narrow date column take two lines; the column's own `truncate` would otherwise keep them on one and cut them. */
const CELL_WORDS = "line-clamp-2 leading-3.5 whitespace-normal";
/** The same for the state's word, which `StateLine` draws with its own `truncate`. */
const STATE_WORDS = "[&_[data-state]>span]:line-clamp-2 [&_[data-state]>span]:leading-3.5 [&_[data-state]>span]:whitespace-normal";

/** Up and down go from name to name across the whole chart; closing from a step first returns to its request. */
function move(e: KeyboardEvent<HTMLElement>, by: -1 | 1) {
  const names = [...(e.currentTarget.closest("[data-gantt-rows]")?.querySelectorAll<HTMLElement>("[data-gantt-name]") ?? [])];
  names[names.indexOf(e.currentTarget) + by]?.focus();
}

/**
 * Which stretch of the calendar is on screen, kept outside React's state: each line reads only the side its own bar lies on,
 * so scrolling draws again only the lines whose side changes.
 */
export function ganttSeen(show: (moment: number) => void) {
  let span: Span | null = null;
  const watchers = new Set<() => void>();
  return {
    get: () => span,
    set: (next: Span) => { span = next; for (const tell of watchers) tell(); },
    watch: (tell: () => void) => { watchers.add(tell); return () => void watchers.delete(tell); },
    /** Brings this moment on screen. */
    show,
  };
}

export const GanttSeen = createContext(ganttSeen(() => {}));

interface SharedProps {
  now: number;
  /** The first moment of the calendar. */
  from: number;
  unit: GanttUnit;
  hidePaths: boolean | undefined;
  /** Without it, pressing a name opens and closes its steps. */
  onOpen?: (bar: TimelineBar) => void;
  /** Keep it the same function between draws, or every row draws again. */
  onToggle: (id: number, open: boolean) => void;
}

interface RowProps extends SharedProps {
  bar: TimelineBar;
  /** The request or task this line opens and closes; on a step, its parent. */
  taskId: number;
  step?: boolean;
  open?: boolean;
  selected?: boolean;
  onAsk?: (bar: TimelineBar) => void;
  /** Only so that a change of language draws the row again. */
  lang: Lang;
  /** The edge of the view the whole bar lies beyond. */
  side: "left" | "right" | null;
}

/** Stays at the edge of the calendar; pressing it scrolls to the bar and leaves the focus on the line's name. */
function EdgeArrow({ side, name, onPress }: { side: "left" | "right"; name: string; onPress: () => void }) {
  const t = TIMELINE_WORDS();
  const Icon = side === "left" ? ArrowLeft : ArrowRight;
  const label = side === "left" ? t.barEarlier(name) : t.barLater(name);
  return (
    <span className={cn("sticky h-full w-0 shrink-0", side === "left" ? "left-(--gantt-w)" : "right-0", Z.raised)}>
      <button type="button" data-gantt-edge={side} aria-label={label} title={label}
        onClick={(e) => { e.currentTarget.closest("[data-gantt-row]")?.querySelector<HTMLElement>("[data-gantt-name]")?.focus({ preventScroll: true }); onPress(); }}
        className={cn("absolute top-1/2 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded border bg-background hover:bg-surface-hover pointer-coarse:h-9 pointer-coarse:w-11", side === "left" ? "left-1" : "right-1", FOCUS)}>
        <Icon aria-hidden className="size-3.5" />
      </button>
    </span>
  );
}

export const GanttRow = memo(function GanttRow({ bar, taskId, step, open, selected, now, from, unit, hidePaths, onOpen, onToggle, onAsk, side }: RowProps) {
  const t = TIMELINE_WORDS();
  const view = useContext(GanttSeen);
  const C = GANTT_COLUMNS;
  const name = taskText(bar.title, hidePaths);
  const shape = shapeOf(bar, now);
  const Icon = STATE_ICON[bar.state];
  const full = (ms: number) => `${longDay(ms)} ${timeOf(ms)}`;
  const start = shape.recorded ? shape.workFrom : null;
  const startWord = shape.recorded ? t.notStarted : t.unknown;
  const keys = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") move(e, e.key === "ArrowDown" ? 1 : -1);
    else if (e.key === "ArrowRight" && !step) onToggle(taskId, true);
    else if (e.key === "ArrowLeft") {
      if (step) e.currentTarget.closest("[data-gantt-task]")?.querySelector<HTMLElement>("[data-gantt-name]")?.focus();
      onToggle(taskId, false);
    } else return;
    e.preventDefault();
  };
  return (
    <div data-gantt-row={bar.id} data-step={step || undefined} className={LINE}>
      <div className={cn(C.table, selected && "bg-tone-info-bg")}>
        <div className={cn(C.line, "text-[11px]")}>
          <span className={C.arrow}>
            {!step && (
              <button type="button" aria-label={t.steps(name)} aria-expanded={!!open} onClick={() => onToggle(taskId, !open)}
                className={cn("flex size-6 cursor-pointer items-center justify-center rounded hover:bg-surface-hover", FOCUS)}>
                <ChevronRight aria-hidden className={cn("size-4 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
              </button>
            )}
          </span>
          <span className={cn(C.no, "text-muted-foreground tabular-nums")}>T-{bar.id}</span>
          <span className={cn(C.name, step && "pl-4")}>
            <span title={barStateWord(bar)} className={cn("flex shrink-0", TONE_CLASSES[timelineTone(bar.state)].text)}><Icon aria-hidden className="size-3.5" /></span>
            <button type="button" data-gantt-name title={name} aria-label={barText(name, bar)} aria-expanded={onOpen || step ? undefined : !!open}
              onClick={() => (onOpen ? onOpen(bar) : !step && onToggle(taskId, !open))} onKeyDown={keys}
              className={cn("h-7 min-w-0 flex-1 scroll-mt-16 cursor-pointer truncate rounded text-left hover:bg-surface-hover",step ? "text-muted-foreground" : "text-sm font-medium", FOCUS)}>{name}</button>
            {onAsk && <Button type="button" size="xs" variant="outline" className="shrink-0 px-1.5" aria-label={REQUEST_WORDS().askAbout(name)} onClick={() => { pickTask(bar.id, bar.title); onAsk(bar); }}>{REQUEST_WORDS().ask}</Button>}
          </span>
          <span data-cell="start" title={start === null ? startWord : full(start)} className={C.start}><span className={CELL_WORDS}>{start === null ? startWord : shortDay(start)}</span></span>
          <span data-cell="end" title={bar.closedAt === null ? t.notFinished : full(bar.closedAt)} className={C.end}><span className={CELL_WORDS}>{bar.closedAt === null ? t.notFinished : shortDay(bar.closedAt)}</span></span>
          <span data-cell="status" title={barStateWord(bar)} className={cn(C.status, STATE_WORDS)}><StateLine bar={bar} /></span>
          <span data-cell="who" title={bar.who?.role} className={C.who}>
            {bar.who && <><AgentAvatar role={bar.who.role} size={16} decorative /><span className="truncate">{bar.who.role}</span></>}
          </span>
        </div>
      </div>
      {side === "left" && <EdgeArrow side={side} name={name} onPress={() => view.show(shape.askedAt)} />}
      <GanttBar bar={bar} name={name} now={now} from={from} unit={unit} onOpen={onOpen} />
      {side === "right" && <EdgeArrow side={side} name={name} onPress={() => view.show(shape.askedAt)} />}
    </div>
  );
});

/** Draws its row again only when the side its bar lies on changes. */
function Line(props: Omit<RowProps, "side">) {
  const view = useContext(GanttSeen);
  const side = () => {
    const span = view.get();
    return span ? sideOf(shapeOf(props.bar, props.now), span) : null;
  };
  return <GanttRow {...props} side={useSyncExternalStore(view.watch, side, side)} />;
}

/** A line with words in the table and nothing in the calendar. */
function Note({ children }: { children: string }) {
  return (
    <div className={LINE}>
      <div className={GANTT_COLUMNS.table}><div className="flex h-full items-center truncate pr-1 pl-22 text-[11px] text-muted-foreground">{children}</div></div>
      <div className="w-(--gantt-cal) shrink-0" />
    </div>
  );
}

export interface GanttTaskProps extends SharedProps {
  row: TimelineRow;
  /** Whether its steps are shown. */
  open: boolean;
  /** The id of the line whose details are docked. */
  selected?: number;
  /** Absent where nothing can be asked about this one. */
  onAsk?: (bar: TimelineBar) => void;
}

export function GanttTask({ row, open, selected, onAsk, ...shared }: GanttTaskProps) {
  const t = TIMELINE_WORDS();
  const lang = currentLang();
  return (
    <div data-gantt-task={row.id}>
      <Line {...shared} bar={row} taskId={row.id} open={open} selected={selected === row.id} onAsk={onAsk} lang={lang} />
      {open && row.steps.map((s) => <Line key={s.id} {...shared} bar={s} taskId={row.id} step selected={selected === s.id} lang={lang} />)}
      {open && row.moreSteps > 0 && <Note>{t.moreSteps(row.moreSteps)}</Note>}
      {open && !row.steps.length && !row.moreSteps && <Note>{t.noSteps}</Note>}
    </div>
  );
}

export interface GanttGroupRowProps {
  name: string;
  hidePaths: boolean | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Counts and the project's link, after the name. */
  info?: ReactNode;
}

/** The line that heads one project's rows. */
export function GanttGroupRow({ name, hidePaths, open, onOpen, info }: GanttGroupRowProps) {
  const shown = taskText(name, hidePaths);
  return (
    <div data-gantt-group className="relative flex h-9 border-b">
      <div className={GANTT_COLUMNS.table}>
        <div className={cn(GANTT_COLUMNS.line, "bg-muted/50")}>
          <button type="button" aria-expanded={open} onClick={() => onOpen(!open)} className={cn("flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded text-left text-sm font-semibold hover:bg-surface-hover", FOCUS)}>
            <span className="flex w-6 shrink-0 justify-center"><ChevronRight aria-hidden className={cn("size-4 motion-safe:transition-transform", open && "rotate-90")} /></span>
            <span className="truncate">{shown}</span>
          </button>
          <div className="ml-auto flex min-w-0 items-center gap-2 overflow-hidden text-[11px] whitespace-nowrap text-muted-foreground">{info}</div>
        </div>
      </div>
      <div className="w-(--gantt-cal) shrink-0 bg-muted/30" />
    </div>
  );
}
