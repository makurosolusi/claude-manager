import type { MouseEvent } from "react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";

/** One choice of a ChoiceMenu. */
export interface Choice<T extends string> { value: T; label: string }

/** Props of a one-of-many menu. */
export interface ChoiceMenuProps<T extends string> {
  /** What is chosen ("Sort", "Market"): the button's accessible name and the menu heading. */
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

const TRIGGER = "inline-flex h-9 items-center gap-1.5 rounded-md border bg-background px-2.5 text-sm text-foreground outline-hidden hover:bg-surface-hover aria-expanded:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 dark:bg-input/30";
const ITEM = "flex min-h-11 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent sm:min-h-8";

/** A styled one-of-many picker (sort order, market): a button that opens a radio menu; arrows, Home/End and Esc work, the pick closes it. */
export function ChoiceMenu<T extends string>({ label, value, options, onChange, icon: Icon, showLabel, className }: ChoiceMenuProps<T>) {
  const current = options.find((o) => o.value === value)?.label ?? value;
  const pick = (v: T, e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
    if (v !== value) onChange(v);
  };
  return (
    <Popover label={label} align="end" trigger={(t) => (
      <button type="button" {...t} aria-label={`${label}: ${current}`} className={cn(TRIGGER, className)}>
        {Icon && <Icon aria-hidden className="size-4 text-muted-foreground" />}
        {showLabel && <span className="text-muted-foreground max-sm:sr-only">{label}:</span>}
        <span className="truncate">{current}</span>
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </button>
    )}>
      <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{label}</p>
      <div role="menu" aria-label={label} className="flex flex-col p-1">
        {options.map((o) => (
          <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} className={ITEM} onClick={(e) => pick(o.value, e)}>
            <span className="flex-1">{o.label}</span>
            {o.value === value && <Check aria-hidden className="size-4" />}
          </button>
        ))}
      </div>
    </Popover>
  );
}
