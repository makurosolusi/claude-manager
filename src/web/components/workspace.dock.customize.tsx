import { useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, SlidersHorizontal } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import type { WidgetState } from "@/lib/workspace.dock.rule.ts";
import { DOCK_CARD_TITLES, type DockCardId, type DockItemId } from "@/lib/workspace.layout.ts";

/** What Customize widgets lists and changes: the widgets this chat can show, in order, and which of them are hidden. */
export interface CustomizeProps {
  /** The line about this chat, then the cards in the saved order, hidden ones included. */
  widgets: readonly DockItemId[];
  hidden: readonly DockItemId[];
  /** The cards the owner turned on or moved: they stay when they have nothing to say. */
  kept: readonly DockCardId[];
  /** What each ticked card does now, as the column draws it; absent while that is not known. */
  states?: Partial<Record<DockCardId, WidgetState>>;
  onShow: (id: DockItemId, on: boolean) => void;
  onMove: (id: DockCardId, delta: -1 | 1) => void;
  onReset: () => void;
  /** False when nothing differs from the default: Reset to default is disabled. */
  changed: boolean;
}

interface HeaderProps extends CustomizeProps {
  /** False in the drawer, whose own title already says Overview. */ titled?: boolean;
  /** This chat's numbers, under the title. */ line?: ReactNode;
  /** How many new cards wait until he looks away, and what lets them in now. */ news?: number; onNews?: () => void;
}

const ICON_BTN = cn("inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent max-sm:size-11", FOCUS);
const TEXT_BTN = cn("inline-flex min-h-7 items-center gap-1.5 rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11", FOCUS);

/**
 * The Overview's title row: "Overview" and the Customize widgets button, which opens a panel right below it (full width of the
 * column, so it also fits the drawer on a phone). Each widget has a Show checkbox and Up/Down buttons; Reset to default restores both.
 * Escape or Done closes the panel and puts the focus back on the button.
 */
export function OverviewHeader({ titled = true, line, news = 0, onNews, ...p }: HeaderProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        {titled && <h2 className="text-sm font-semibold">Overview</h2>}
        {/* In this row, so that news never moves the card he is on; Customize gives up its words for it. */}
        {news > 0 && <button type="button" onClick={onNews} className={cn(TEXT_BTN, "text-foreground")}>{news} new</button>}
        <button ref={button} type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)} className={cn(TEXT_BTN, "ml-auto")}>
          <SlidersHorizontal aria-hidden className="size-3.5" /><span className={news > 0 ? "sr-only" : undefined}>Customize widgets</span>
        </button>
      </div>
      {line}
      {open && <CustomizePanel id={panelId} {...p} onClose={close} />}
    </div>
  );
}

const STATE_WORDS: Record<WidgetState, string> = { shown: "shown", soon: "shown soon", empty: "empty now" };

/** "7 shown, 3 empty now, 1 off"; a part with nothing in it is left out. */
function widgetsLine(cards: readonly DockCardId[], hidden: readonly DockItemId[], states: NonNullable<CustomizeProps["states"]>): string {
  const off = cards.filter((c) => hidden.includes(c)).length;
  const on = cards.filter((c) => !hidden.includes(c)).map((c) => states[c]);
  const empty = on.filter((s) => s === "empty").length;
  const shown = on.filter((s) => s === "shown" || s === "soon").length;
  return [shown && `${shown} shown`, empty && `${empty} empty now`, off && `${off} off`].filter(Boolean).join(", ");
}

/** The open panel: what is on screen, then a Show checkbox and Up/Down per widget, Reset to default and Done. */
export function CustomizePanel({ id, widgets, hidden, kept, states = {}, onShow, onMove, onReset, changed, onClose }: CustomizeProps & { id: string; onClose: () => void }) {
  const cards = widgets.filter((w): w is DockCardId => w !== "session");
  /** The one word after a title. */
  const word = (w: DockItemId): string | undefined => {
    if (w === "session") return "line above";
    if (hidden.includes(w)) return undefined;
    if (kept.includes(w)) return "always shown";
    return states[w] && STATE_WORDS[states[w]];
  };
  return (
    <section id={id} aria-label="Customize widgets" className="flex flex-col gap-2 rounded-lg border bg-card p-3"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <p className="text-xs font-medium tabular-nums" data-widgets="">{widgetsLine(cards, hidden, states)}</p>
      <p className="text-xs text-muted-foreground">Empty ones hide, unless you turned them on or moved them.</p>
      <ul className="flex flex-col gap-1">
        {widgets.map((w) => {
          const title = DOCK_CARD_TITLES[w];
          return (
            <li key={w} className="flex items-center gap-2">
              <label className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm max-sm:min-h-11">
                <input type="checkbox" className={cn("size-4 shrink-0", FOCUS)} checked={!hidden.includes(w)} onChange={(e) => onShow(w, e.target.checked)} />
                {title}
                {word(w) && <span className="text-xs text-muted-foreground">{word(w)}</span>}
              </label>
              {w !== "session" && (
                <>
                  <button type="button" aria-label={`Move ${title} up`} disabled={w === cards[0]} onClick={() => onMove(w, -1)} className={ICON_BTN}><ChevronUp aria-hidden className="size-3.5" /></button>
                  <button type="button" aria-label={`Move ${title} down`} disabled={w === cards.at(-1)} onClick={() => onMove(w, 1)} className={ICON_BTN}><ChevronDown aria-hidden className="size-3.5" /></button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-2">
        <button type="button" disabled={!changed} onClick={onReset} className={cn("min-h-7 rounded px-2 text-xs text-muted-foreground hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent max-sm:min-h-11", FOCUS)}>Reset to default</button>
        <button type="button" onClick={onClose} className={cn("min-h-7 rounded border px-3 text-xs hover:bg-accent max-sm:min-h-11", FOCUS)}>Done</button>
      </div>
    </section>
  );
}
