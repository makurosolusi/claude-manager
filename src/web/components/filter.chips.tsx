// The one row of single-choice filter chips (Material filter chips): each a toggle button with `aria-pressed` and, if known, its count.
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { SELECTED } from "@/lib/selected.style.ts";

export interface FilterChip<T extends string> { value: T; label: string; /** Items behind this chip; a chip at 0 is left out. */ count?: number }

export interface FilterChipsProps<T extends string> {
  /** The group's accessible name ("Filter by state"). */
  label: string;
  options: readonly FilterChip<T>[];
  value: T;
  onChange: (value: T) => void;
  /** The "show everything" chip: pressing the chosen chip again goes back to it. */
  allValue?: T;
  className?: string;
}

const CHIP = "inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs max-sm:min-h-11 max-sm:px-3 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The chip's look, on or off: also worn by the multi-choice facet button. */
export const chipClass = (on: boolean): string => cn(CHIP, on ? SELECTED : "text-muted-foreground hover:bg-surface-hover");

/** Renders nothing when there is nothing to filter: fewer than two chips left. */
export function FilterChips<T extends string>({ label, options, value, onChange, allValue, className }: FilterChipsProps<T>) {
  const shown = options.filter((o) => o.count === undefined || o.count > 0 || o.value === value);
  if (shown.length < 2) return null;
  return (
    <div role="group" aria-label={label} className={cn("flex min-w-0 flex-wrap gap-1", className)}>
      {shown.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value === value && allValue !== undefined ? allValue : o.value)}
          className={chipClass(o.value === value)}>
          {o.label}
          {o.count !== undefined && <span className="tabular-nums">{fmtInt(o.count)}</span>}
        </button>
      ))}
    </div>
  );
}
