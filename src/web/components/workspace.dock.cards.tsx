import { useRef, type DragEvent, type ReactNode, type RefObject } from "react";
import { ChevronRight, GripVertical, Inbox, TriangleAlert } from "lucide-react";
import { CardHeightGrip, type SetCardHeight } from "@/components/dock.card.height.tsx";
import { factMarks, Mark } from "@/components/workspace.dock.marks.tsx";
import { CardControls, NARROW_ON_HOVER, ON_HOVER } from "@/components/workspace.dock.menu.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { ICONS } from "@/components/workspace.dock.icons.ts";
import { Stamp } from "@/components/stamp.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useScrollEdges } from "@/lib/scroll.edges.ts";
import { useKeptHeight } from "@/lib/workspace.dock.height.ts";
import type { DockFacts } from "@/lib/workspace.dock.rule.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    over: (max: number, many: string) => `more than ${max} ${many}`, orMore: (n: number, many: string) => `${n} or more ${many}`,
    move: (title: string) => `Move ${title} widget. Drag, or press the arrow keys`, drag: "Drag to reorder", retry: "Try again",
    stale: (what: string, old: boolean) => (old ? `Couldn't check ${what}. This may be old.` : `Couldn't check ${what}.`),
  },
  {
    over: (max, many) => `lebih dari ${max} ${many}`, orMore: (n, many) => `${n} atau lebih ${many}`,
    move: (title) => `Pindahkan widget ${title}. Seret, atau tekan tombol panah`, drag: "Seret untuk mengurutkan", retry: "Coba lagi",
    stale: (what, old) => (old ? `Tidak bisa memeriksa ${what}. Data ini mungkin lama.` : `Tidak bisa memeriksa ${what}.`),
  },
);

/** The number beside a card's title, and what it counts. */
export interface CardCount { n: number; one: string; many: string; /** There are more than `n`, not known how many. */ more?: boolean; /** They wait for the owner. */ warn?: boolean }
const COUNT_MAX = 999;

/** Nothing at zero: never "0". */
export const cardCount = (n: number, one: string, many: string, how: Pick<CardCount, "more" | "warn"> = {}): CardCount | undefined => (n > 0 ? { n, one, many, ...how } : undefined);

/** A block's closed line beside its number: without the number it starts with, when the title says that one already. A tile keeps it. */
export const beside = (meta: string, count?: CardCount): string => (count && !count.more && count.n <= COUNT_MAX && meta.startsWith(`${count.n} `) ? meta.slice(`${count.n} `.length) : meta);

/** The number as text, for a tile's fact and its mark. */
export const countText = ({ n, more }: CardCount): string => (n > COUNT_MAX ? `${COUNT_MAX}+` : `${n}${more ? "+" : ""}`);

/** The number as seen; a screen reader hears what it counts. */
export function CountMark({ count }: { count?: CardCount }) {
  if (!count) return null;
  const { n, one, many, more, warn } = count;
  const over = n > COUNT_MAX;
  return (
    <span className={cn("shrink-0 text-sm tabular-nums", warn ? "font-semibold text-tone-warning-fg" : "text-muted-foreground")}>
      <span aria-hidden>{countText(count)}</span>
      <span className="sr-only">, {over ? SAY().over(COUNT_MAX, many) : more ? SAY().orMore(n, many) : `${n} ${n === 1 ? one : many}`}</span>
    </span>
  );
}

/** What a widget hands to the column: what it knows (the rule decides whether it shows), its closed line and its body. */
export interface CardView {
  facts: DockFacts;
  /** Beside the title, open or closed. */
  count?: CardCount;
  /** One line beside the title while the card is closed. */
  meta?: string;
  /** The tooltip of that line, where it says more than the line has room for. */
  metaTitle?: string;
  /** `meta` can name people: it is kept from a manager who reads this page. */
  privateMeta?: boolean;
  /** A tile's fact until the first read: one neutral line instead of a grey bar. */
  unread?: string;
  /** Somebody waits for him though the count does not say so: a tile's fact takes the warning tone. */
  warn?: boolean;
  /** Beside the title, open or closed (the faces of Working now). */
  head?: ReactNode;
  /** A control of the body that sits in the header, such as its search button; pressing it opens the card. */
  tool?: ReactNode;
  body: ReactNode;
  /** Reads the card again. */
  retry?: () => void;
  /** Shown whether the card is on screen or not: the toast of its last action. */
  toast?: ReactNode;
}

/**
 * The summary's right padding, by the number of header buttons over it. In a narrow column all but "⋯" make room only while they are
 * seen (pointed at, focused, or always for a finger), so that the title stays whole.
 */
const NARROW_ROOM = "@max-[15rem]:pr-11 pointer-fine:@max-[15rem]:group-hover/slot:pr-[var(--room)] @max-[15rem]:group-focus-within/slot:pr-[var(--room)] pointer-coarse:@max-[15rem]:pr-[var(--room)]";
export const HEADER_ROOM = ["pr-11 max-sm:pr-14", "pr-11 max-sm:pr-14", `pr-[4.5rem] max-sm:pr-[6.75rem] [--room:4.5rem] ${NARROW_ROOM}`, `pr-[6.75rem] max-sm:pr-[9.75rem] [--room:6.75rem] ${NARROW_ROOM}`];

/** DOM id of a dock card (the status line scrolls to and focuses `now`). */
export const dockCardDomId = (id: DockCardId) => `dock-${id}`;

/** A small card's title line: from `sm` up room for the grip and "⋯", seen or not, so a wrapped title never moves under the pointer; a phone has "⋯" only. */
export const TILE_TITLE = "flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground max-sm:pr-10 sm:pr-11";
/** On the slot a dragged card is over. */
export const DROP_RING = "rounded-lg ring-2 ring-primary/60";

/** What a card needs to be moved: drag events of its handle and slot, and the keyboard step. */
export interface CardReorder {
  over: boolean;
  /** Whether it is the first or the last card on screen: there is no step past that end. */
  first?: boolean; last?: boolean;
  onMove: (delta: -1 | 1) => void;
  onDragStart: (e: DragEvent) => void; onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void;
}

/** The step of an arrow key: small cards stand side by side, so left and right move one too. */
const STEP: Partial<Record<string, -1 | 1>> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };

/** The grip of a card: drag it, or focus it and press an arrow key (Alt not needed) to move the card. */
export function ReorderHandle({ title, r }: { title: string; r: CardReorder }) {
  return (
    <button type="button" draggable aria-label={SAY().move(title)} title={SAY().drag}
      onDragStart={r.onDragStart} onDragEnd={r.onDragEnd}
      onKeyDown={(e) => { const step = STEP[e.key]; if (step) { e.preventDefault(); r.onMove(step); } }}
      className={cn("inline-flex size-7 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent max-sm:size-11", FOCUS)}>
      <GripVertical aria-hidden className="size-3.5" />
    </button>
  );
}

/**
 * A card's title and what stands beside it, on one line: what has no room wraps out of sight, the last first (faces, then the number),
 * so the title is cut only when it has no room by itself. `wraps` (a small card): it takes more lines instead and is never cut.
 */
export const TitleRow = ({ title, className, wraps, children }: { title: string; className?: string; wraps?: boolean; children?: ReactNode }) => (
  <span className={cn("flex min-w-0 flex-[0_1_auto] flex-wrap gap-x-2 overflow-hidden", wraps ? "items-start" : "h-5 items-center")}>
    <span title={title} className={cn("max-w-full min-w-0", wraps ? "py-0.5 leading-4 break-words" : "truncate leading-5", className)}>{title}</span>
    {/* No height of its own: on a line below the title it is out of sight and takes no room. */}
    {wraps && children ? <span className="-mb-5 flex h-5 items-center">{children}</span> : children}
  </span>
);

// The one frame of a widget, told apart by tone only: page, body, header band. A folded card is all band.
/** Around the card and its header buttons, whose hover must show on the band. */
export const WIDGET_SLOT = "group/slot relative min-w-0 [--accent:var(--widget-inset-hover)]";
export const WIDGET_CARD = "group/card rounded-lg bg-widget";
export const WIDGET_BAND = "cursor-pointer list-none rounded-lg bg-widget-head hover:bg-widget-hover group-open/card:rounded-b-none motion-safe:transition-colors [&::-webkit-details-marker]:hidden";
/** What a body draws (hover rows, chips, skeleton bars, meters) takes tones that show on the body. */
export const WIDGET_INSET = "[--muted:var(--widget-inset)] [--secondary:var(--widget-inset)]";
export const WIDGET_BODY = cn("flex flex-col gap-2 p-3", WIDGET_INSET);

/**
 * A card's body; with a height he dragged it to, what no longer fits scrolls instead of being squeezed, faded out at an edge that hides
 * more. A body may lay itself out for that height through `group-data-sized/body:`.
 */
export const CardBody = ({ ref, height, children }: { ref: RefObject<HTMLDivElement | null>; height?: number; children: ReactNode }) => {
  useScrollEdges(ref, height !== undefined);
  return (
    <div ref={ref} data-sized={height === undefined ? undefined : ""} style={height === undefined ? undefined : { height }}
      className={height === undefined ? WIDGET_BODY : cn(WIDGET_BODY, "group/body card-scroll-fade overflow-y-auto *:shrink-0")}>{children}</div>
  );
};
/** The header's row; the summary around it adds its right padding for the buttons over it. */
export const WIDGET_HEAD = cn(WIDGET_BAND, "flex min-h-10 items-center gap-2 pl-3 max-sm:min-h-11", FOCUS);

/** What the header of an open or big card says, on one line. */
export const WidgetHead = ({ id, title, children }: { id: DockCardId; title: string; children?: ReactNode }) => {
  const Icon = ICONS[id];
  return (
    <>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open/card:rotate-90 motion-safe:transition-transform" />
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <TitleRow title={title} className="text-sm font-semibold">{children}</TitleRow>
    </>
  );
};

/** A block of the Overview: a full-width `<details>` with news in it; its open state is the owner's, remembered. */
export function DockCard({ id, title, count, meta, metaTitle, privateMeta, warn, head, tool, menu, collapsed, onToggle, reorder, chat, unread, height, onHeight, children }: {
  id: DockCardId; title: string; count?: CardCount; meta?: string; metaTitle?: string; privateMeta?: boolean; /** The folded line takes the warning tone. */ warn?: boolean; /** Beside the title, open or closed. */ head?: ReactNode; tool?: ReactNode; collapsed: boolean; onToggle: (id: DockCardId, open: boolean) => void;
  /** Reorder by drag (the handle) or keyboard (arrow keys on the handle); absent: no handle. */ reorder?: CardReorder;
  /** The "⋯" menu. */ menu?: ReactNode;
  /** Whose column it is in, and whether the card was not read yet: until then it is as tall as it was. */ chat?: string; unread?: boolean;
  /** The body's height he dragged it to; without `onHeight` there is no grip. */ height?: number; onHeight?: SetCardHeight;
  children: ReactNode;
}) {
  const card = useRef<HTMLDetailsElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const minHeight = useKeptHeight(card, id, { chat, open: !collapsed, unread, sized: height !== undefined });
  return (
    // The header controls sit beside the details, not in it: a button inside the summary would also toggle the card, and a closed
    // details hides everything but its summary. The summary keeps room for them.
    <div data-widget={id} className={cn(WIDGET_SLOT, "col-span-full motion-safe:transition-opacity motion-safe:starting:opacity-0", reorder?.over && DROP_RING)} onDragOver={reorder?.onDragOver} onDrop={reorder?.onDrop}>
    <details ref={card} id={dockCardDomId(id)} style={{ minHeight }} open={!collapsed} onToggle={(e) => { if (e.currentTarget.open === collapsed) onToggle(id, e.currentTarget.open); }} className={WIDGET_CARD}>
      <summary className={cn(WIDGET_HEAD, HEADER_ROOM[[tool, reorder, menu].filter(Boolean).length])}>
        <WidgetHead id={id} title={title}><CountMark count={count} />{head}</WidgetHead>
        {meta && <span data-drive={privateMeta ? "private" : undefined} title={metaTitle ?? beside(meta, count)} className={cn("min-w-0 flex-1 truncate text-right text-xs group-open/card:hidden", warn ? TONE_CLASSES.warning.text : "text-muted-foreground")}>{factMarks(beside(meta, count))}</span>}
      </summary>
      <CardBody ref={body} height={height}>{children}</CardBody>
    </details>
    {(tool || reorder || menu) && (
      <CardControls>
        {tool && (
          <span className={cn("inline-flex", ON_HOVER)} onClickCapture={(e) => {
            const card = document.getElementById(dockCardDomId(id));
            if (!(card instanceof HTMLDetailsElement) || card.open) return;
            card.open = true;
            // A tool already on, in a closed card, is only brought into view: the press must not turn it off.
            if ((e.target as Element).closest('[aria-pressed="true"]')) e.stopPropagation();
          }}>{tool}</span>
        )}
        {reorder && <span className={cn("inline-flex", NARROW_ON_HOVER)}><ReorderHandle title={title} r={reorder} /></span>}
        {menu}
      </CardControls>
    )}
    {onHeight && !collapsed && <CardHeightGrip title={title} body={body} height={height} onHeight={onHeight} />}
    </div>
  );
}

/** Above a card's rows when its own read failed: what is shown is old. The server being gone is the column's message, not the card's. */
export function StaleNote({ what, facts, onRetry }: { what: string; facts: Pick<DockFacts, "fail" | "okAt">; onRetry: () => void }) {
  if (!facts.fail || facts.fail.offline) return null;
  return (
    <div role="alert" title={facts.fail.message} className={cn("flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg", TAP_ROW)}>
      <span><Mark icon={TriangleAlert} />{SAY().stale(what, !!facts.okAt)}{facts.okAt && <>{" "}<Stamp at={new Date(facts.okAt).toISOString()} className="text-inherit" /></>}</span>
      <Button size="xs" variant="outline" className={TAP} onClick={onRetry}>{SAY().retry}</Button>
    </div>
  );
}

/** What an empty card the owner kept says when he opens it. */
export const NothingNow = ({ children, mark = <Mark icon={Inbox} /> }: { children: ReactNode; /** Another picture: not checked, or still read. */ mark?: ReactNode }) => <p className="text-xs text-muted-foreground">{mark}{children}</p>;
