import { useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { menuStep, useFollow } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";

/** One choice of a ChoiceMenu. */
export interface Choice<T extends string> { value: T; label: string }

/** Props of a one-of-many menu. */
export interface ChoiceMenuProps<T extends string> {
  /** What is chosen ("Sort", "Market"): the button's accessible name and the menu's. */
  label: string;
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  /** 16px icon before the chosen label. */
  icon?: LucideIcon;
  /** Show the label before the value on wide screens ("Sort: Name"). */
  showLabel?: boolean;
  className?: string;
}

const GAP_PX = 4;
const EDGE_PX = 8;
const ITEM = "[role=menuitemradio]";
const TRIGGER = "inline-flex h-9 items-center gap-1.5 rounded-md border bg-background px-2.5 text-sm text-foreground outline-hidden hover:bg-surface-hover aria-expanded:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 dark:bg-input/30";
const ROW = "flex min-h-11 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent sm:min-h-8";

/** Index the focus moves to: arrows wrap, Home/End jump, a letter jumps to the next item starting with it; null for other keys. */
export function choiceStep(key: string, at: number, labels: readonly string[]): number | null {
  const n = labels.length;
  if (!n) return null;
  const nav = menuStep(key, at, n);
  if (nav !== null) return nav;
  if (key.length !== 1 || !key.trim()) return null;
  const k = key.toLowerCase();
  for (let i = 1; i <= n; i++) {
    const j = (Math.max(at, -1) + i + n) % n;
    if (labels[j]!.trim().toLowerCase().startsWith(k)) return j;
  }
  return null;
}

/** Roving tabindex: only the focused item is in the tab order. */
function focusItem(items: readonly HTMLElement[], i: number): void {
  items.forEach((el, j) => { el.tabIndex = j === i ? 0 : -1; });
  items[i]?.focus();
}

/** Keys of the open menu: arrows, Home/End and type-ahead move between items; Esc closes it and returns focus to the trigger. */
export function onChoiceKey(e: KeyboardEvent<HTMLElement>, trigger: () => HTMLElement | null): void {
  const menu = e.currentTarget;
  // Tab leaves a menu: close it and go on from the button.
  if (e.key === "Tab") {
    menu.hidePopover?.();
    trigger()?.focus();
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    menu.hidePopover?.();
    trigger()?.focus();
    return;
  }
  const items = [...menu.querySelectorAll<HTMLElement>(ITEM)];
  const next = choiceStep(e.key, items.indexOf(document.activeElement as HTMLElement), items.map((el) => el.textContent ?? ""));
  if (next === null) return;
  e.preventDefault();
  focusItem(items, next);
}

/** A styled one-of-many picker (sort order, market): a button that opens a radio menu on the checked item; the pick closes it. */
export function ChoiceMenu<T extends string>({ label, value, options, onChange, icon: Icon, showLabel, className }: ChoiceMenuProps<T>) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value)?.label ?? value;
  const pick = (v: T, e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
    btn.current?.focus();
    if (v !== value) onChange(v);
  };
  const menuRef = useRef<HTMLDivElement>(null);
  // Placed under the trigger (above when there is no room), like ui/popover; the menu itself is the popover, with no wrapper.
  const place = () => {
    const el = menuRef.current;
    const r = btn.current?.getBoundingClientRect();
    if (!el || !r) return;
    const below = innerHeight - r.bottom - GAP_PX - EDGE_PX;
    const flip = el.offsetHeight > below && r.top > below;
    el.style.left = `${Math.max(EDGE_PX, Math.min(r.right - el.offsetWidth, innerWidth - el.offsetWidth - EDGE_PX))}px`;
    el.style.top = `${flip ? Math.max(EDGE_PX, r.top - el.offsetHeight - GAP_PX) : r.bottom + GAP_PX}px`;
  };
  useFollow(open, menuRef, place);
  return (
    <>
      <button ref={btn} type="button" popoverTarget={id} aria-haspopup="menu" aria-expanded={open} aria-controls={id} aria-label={`${label}: ${current}`} className={cn(TRIGGER, className)}>
        {Icon && <Icon aria-hidden className="size-4 text-muted-foreground" />}
        {showLabel && <span className="text-muted-foreground max-sm:sr-only">{label}:</span>}
        <span className="truncate">{current}</span>
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </button>
      <div ref={menuRef} id={id} popover="auto" role="menu" aria-label={label} onKeyDown={(e) => onChoiceKey(e, () => btn.current)}
        onToggle={(e) => {
          const el = e.currentTarget;
          setOpen(e.newState === "open");
          if (e.newState !== "open") return;
          place();
          const items = [...el.querySelectorAll<HTMLElement>(ITEM)];
          focusItem(items, Math.max(0, items.findIndex((i) => i.getAttribute("aria-checked") === "true")));
        }}
        className="fixed inset-auto m-0 min-w-48 max-w-[calc(100vw-1rem)] overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
        {options.map((o) => (
          <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} className={ROW} onClick={(e) => pick(o.value, e)}>
            <span className="flex-1">{o.label}</span>
            {o.value === value && <Check aria-hidden className="size-4" />}
          </button>
        ))}
      </div>
    </>
  );
}
