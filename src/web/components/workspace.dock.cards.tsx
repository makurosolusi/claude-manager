import type { DragEvent, ReactNode } from "react";
import { ChevronRight, GripVertical } from "lucide-react";
import { ExpandButton } from "@/components/dock.expand.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import type { DockFacts } from "@/lib/workspace.dock.rule.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    over: (max: number, many: string) => `more than ${max} ${many}`, orMore: (n: number, many: string) => `${n} or more ${many}`,
    move: (title: string) => `Move ${title} widget. Drag, or press Up or Down arrow`, drag: "Drag to reorder", retry: "Try again",
    stale: (what: string, old: boolean) => (old ? `Couldn't check ${what}. This may be old.` : `Couldn't check ${what}.`),
  },
  {
    over: (max, many) => `lebih dari ${max} ${many}`, orMore: (n, many) => `${n} atau lebih ${many}`,
    move: (title) => `Pindahkan widget ${title}. Seret, atau tekan panah Atas atau Bawah`, drag: "Seret untuk mengurutkan", retry: "Coba lagi",
    stale: (what, old) => (old ? `Tidak bisa memeriksa ${what}. Data ini mungkin lama.` : `Tidak bisa memeriksa ${what}.`),
  },
);

/** The number beside a card's title, and what it counts. */
export interface CardCount { n: number; one: string; many: string; /** There are more than `n`, not known how many. */ more?: boolean; /** They wait for the owner. */ warn?: boolean }
const COUNT_MAX = 999;

/** Nothing at zero: never "0". */
export const cardCount = (n: number, one: string, many: string, how: Pick<CardCount, "more" | "warn"> = {}): CardCount | undefined => (n > 0 ? { n, one, many, ...how } : undefined);

/** A part of the closed line: without its number when the title says that number already. */
export const countedWords = (n: number, words: string, count?: CardCount): string => (count && n === count.n && !count.more && n <= COUNT_MAX ? words : `${n} ${words}`);

/** The number as seen; a screen reader hears what it counts. */
export function CountMark({ count }: { count?: CardCount }) {
  if (!count) return null;
  const { n, one, many, more, warn } = count;
  const over = n > COUNT_MAX;
  return (
    <span className={cn("shrink-0 text-sm tabular-nums", warn ? "font-semibold text-tone-warning-fg" : "text-muted-foreground")}>
      <span aria-hidden>{over ? `${COUNT_MAX}+` : `${n}${more ? "+" : ""}`}</span>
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
  /** Beside the title, open or closed (the faces of Working now). */
  head?: ReactNode;
  /** A button in the card's header, open or closed. */
  action?: CardAction;
  /** A control of the body that sits in the header, such as its search button; pressing it opens the card. */
  tool?: ReactNode;
  body: ReactNode;
  /** Shown whether the card is on screen or not: the toast of its last action. */
  toast?: ReactNode;
}

/** A header button that opens its card and puts the focus on `focus` (a selector in the body). */
export interface CardAction { label: string; icon: ReactNode; focus: string }

/** Opens a card (never closes it) and focuses what matches `selector` inside, at once: a phone opens its keyboard only within the tap. */
export function openAndFocus(card: Pick<HTMLDetailsElement, "open" | "querySelector">, selector: string): void {
  card.open = true;
  card.querySelector<HTMLElement>(selector)?.focus();
}

/** The summary's right padding, by the number of header buttons over it. */
const HEADER_ROOM = ["pr-11 max-sm:pr-14", "pr-11 max-sm:pr-14", "pr-[4.5rem] max-sm:pr-[6.75rem]", "pr-[6.75rem] max-sm:pr-[9.75rem]"];

/** DOM id of a dock card (the status line scrolls to and focuses `now`). */
export const dockCardDomId = (id: DockCardId) => `dock-${id}`;

/** What a card needs to be moved: drag events of its handle and slot, and the keyboard step. */
export interface CardReorder {
  over: boolean;
  onMove: (delta: -1 | 1) => void;
  onDragStart: (e: DragEvent) => void; onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void;
}

/** The grip of a card: drag it, or focus it and press ↑/↓ (Alt not needed) to move the card. */
function ReorderHandle({ title, r }: { title: string; r: CardReorder }) {
  return (
    <button type="button" draggable aria-label={SAY().move(title)} title={SAY().drag}
      onDragStart={r.onDragStart} onDragEnd={r.onDragEnd}
      onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); r.onMove(e.key === "ArrowUp" ? -1 : 1); } }}
      className={cn("inline-flex size-7 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent max-sm:size-11", FOCUS)}>
      <GripVertical aria-hidden className="size-3.5" />
    </button>
  );
}

/** One collapsible dock card: a `<details>` whose title row shows a one-line summary while closed; the open state is the owner's, remembered. */
export function DockCard({ id, title, count, meta, head, action, tool, collapsed, onToggle, onExpand, reorder, children }: {
  id: DockCardId; title: string; count?: CardCount; meta?: string; /** Beside the title, open or closed. */ head?: ReactNode; action?: CardAction; tool?: ReactNode; collapsed: boolean; onToggle: (id: DockCardId, open: boolean) => void;
  /** Reorder by drag (the handle) or keyboard (↑/↓ on the handle); absent: no handle. */ reorder?: CardReorder;
  /** Enlarges the card into the expanded layer (the header's Expand button). */ onExpand?: () => void;
  children: ReactNode;
}) {
  return (
    // The header controls sit beside the details, not in it: a button inside the summary would also toggle the card, and a closed
    // details hides everything but its summary. The summary keeps room for them.
    <div data-widget={id} className={cn("relative", reorder?.over && "rounded-lg ring-2 ring-primary/60")} onDragOver={reorder?.onDragOver} onDrop={reorder?.onDrop}>
    <details id={dockCardDomId(id)} open={!collapsed} onToggle={(e) => { if (e.currentTarget.open === collapsed) onToggle(id, e.currentTarget.open); }} className="group/card rounded-lg border bg-card">
      <summary className={cn("flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg pl-3 hover:bg-accent/50 motion-safe:transition-colors max-sm:min-h-11 [&::-webkit-details-marker]:hidden", HEADER_ROOM[[action, tool, reorder, onExpand].filter(Boolean).length], FOCUS)}>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open/card:rotate-90 motion-safe:transition-transform" />
        <span title={title} className="min-w-0 truncate text-sm font-medium">{title}</span>
        <CountMark count={count} />
        {head}
        {meta && <span title={meta} className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground group-open/card:hidden">{meta}</span>}
      </summary>
      <div className="flex flex-col gap-2 border-t p-3">{children}</div>
    </details>
    {(action || tool || onExpand || reorder) && (
      <div className="absolute top-1.5 right-2 flex items-center gap-1.5 max-sm:top-0">
        {action && (
          <button type="button" aria-label={action.label} title={action.label}
            onClick={() => { const card = document.getElementById(dockCardDomId(id)); if (card instanceof HTMLDetailsElement) openAndFocus(card, action.focus); }}
            className={cn("inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent max-sm:size-11", FOCUS)}>
            {action.icon}
          </button>
        )}
        {reorder && <ReorderHandle title={title} r={reorder} />}
        {tool && (
          <span className="contents" onClickCapture={(e) => {
            const card = document.getElementById(dockCardDomId(id));
            if (!(card instanceof HTMLDetailsElement) || card.open) return;
            card.open = true;
            // A tool already on, in a closed card, is only brought into view: the press must not turn it off.
            if ((e.target as Element).closest('[aria-pressed="true"]')) e.stopPropagation();
          }}>{tool}</span>
        )}
        {onExpand && <ExpandButton id={id} title={title} onClick={onExpand} />}
      </div>
    )}
    </div>
  );
}

/** Above a card's rows when its own read failed: what is shown is old. The server being gone is the column's message, not the card's. */
export function StaleNote({ what, facts, onRetry }: { what: string; facts: Pick<DockFacts, "fail" | "okAt">; onRetry: () => void }) {
  if (!facts.fail || facts.fail.offline) return null;
  return (
    <div role="alert" title={facts.fail.message} className={cn("flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg", TAP_ROW)}>
      <span>{SAY().stale(what, !!facts.okAt)}</span>
      <Button size="xs" variant="outline" className={TAP} onClick={onRetry}>{SAY().retry}</Button>
    </div>
  );
}

/** What an empty card the owner kept says when he opens it. */
export const NothingNow = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>;
