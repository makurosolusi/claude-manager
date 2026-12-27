import type { KeyboardEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_FILL, SELECTED_LINE } from "@/lib/selected.style.ts";

/** One tab. `icon` stands before the label; `marker` is a small mark after the label (an unread dot); `count` a muted number. */
export interface TabItem<T extends string = string> { id: T; label: string; icon?: LucideIcon; count?: number; marker?: ReactNode }

/** Props of Tabs. */
export interface TabsProps<T extends string> {
  items: readonly TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Name of the tab row ("Managers views"). */
  label: string;
  /** Id prefix: tab `${idBase}-tab-${id}`, panel `${idBase}-panel-${id}` (put that id on the panel). */
  idBase: string;
  /** `line` is an underline row (page tabs); `segment` is a pill group on a muted track (filters). */
  variant?: "line" | "segment";
  /** Smaller text and padding, for a row in a narrow card. */
  dense?: boolean;
  /** Content after the tabs, kept in view while the tabs scroll (a count, a button). */
  end?: ReactNode;
}

/** Index a tab key moves to (wrapping), or -1 for other keys or no tabs. */
export function tabStep(key: string, at: number, count: number): number {
  if (count < 1) return -1;
  if (key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowLeft") return (at - 1 + count) % count;
  return key === "Home" ? 0 : key === "End" ? count - 1 : -1;
}

const TAB = "inline-flex h-touch shrink-0 items-center whitespace-nowrap text-sm font-medium focus-ring-inset sm:h-hit";
const LINE = "rounded-none border-b-2 px-3";
const SEGMENT = "rounded-md px-3";
const IDLE = "text-muted-foreground hover:text-foreground";
const TRACK = "flex min-w-0 w-fit max-w-full items-center gap-1 rounded-lg bg-muted p-0.5";

/** One pill of a pill row: a `segment` tab, or a link in a `PillNav`. */
export const pillClass = (on: boolean): string => cn(TAB, SEGMENT, on ? SELECTED_FILL : IDLE);

/** The pill row for links (views inside a page): each child takes `pillClass` and the current one `aria-current="page"`. */
export function PillNav({ label, current, children }: { label: string; current: string; children: ReactNode }) {
  return (
    <nav aria-label={label} className={TRACK}>
      <ScrollFade keep='[aria-current="page"]' keepKey={current} className="flex gap-1">{children}</ScrollFade>
    </nav>
  );
}

/**
 * Tab row: arrow keys / Home / End move and select, a row wider than its box scrolls sideways with an edge fade and the active tab
 * scrolls into view. The page must render the selected panel with `id="${idBase}-panel-${id}"`, `role="tabpanel"` and
 * `aria-labelledby="${idBase}-tab-${id}"`. Renders nothing with no tabs. Has no hooks of its own, so it can be called directly.
 */
export function Tabs<T extends string>({ items, value, onChange, label, idBase, variant = "line", end, dense }: TabsProps<T>) {
  if (!items.length) return null;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = tabStep(e.key, items.findIndex((t) => t.id === value), items.length);
    if (to < 0) return;
    e.preventDefault();
    onChange(items[to]!.id);
    document.getElementById(`${idBase}-tab-${items[to]!.id}`)?.focus();
  };
  const line = variant === "line";
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className={line ? "flex min-w-0 items-center gap-1 border-b" : TRACK}>
      <ScrollFade keep='[aria-selected="true"]' keepKey={value} className="flex gap-1">
        {items.map((t) => {
          const on = t.id === value;
          return (
            <button key={t.id} id={`${idBase}-tab-${t.id}`} type="button" role="tab" aria-selected={on} aria-controls={`${idBase}-panel-${t.id}`}
              tabIndex={on ? 0 : -1} onClick={() => onChange(t.id)}
              className={cn(TAB, line ? LINE : SEGMENT, dense && "px-2 text-xs", on
                ? (line ? SELECTED_LINE : SELECTED_FILL)
                : cn(IDLE, line && "border-transparent"))}>
              {t.icon && <t.icon aria-hidden className={cn("mr-1.5 shrink-0", dense ? "size-3.5" : "size-4")} />}
              {t.label}
              {t.count !== undefined && <span className="ml-1.5 tabular-nums text-fg-subtle">{t.count}</span>}
              {t.marker !== undefined && <span className="ml-1.5 inline-flex">{t.marker}</span>}
            </button>
          );
        })}
      </ScrollFade>
      {end !== undefined && <div className="ml-auto flex shrink-0 items-center pl-2">{end}</div>}
    </div>
  );
}
