import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/cn.ts";
import { RANGES, type Range } from "@/lib/range.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";

const LABEL: Record<Range, string> = { "24h": "24h", "7d": "7d", "30d": "30d", "90d": "90d", all: "All" };

/** Time-range control: a select on phones, a segmented group from sm up. The shell renders it only on pages filtered by time. */
export function RangePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    // Never squeezed by the top bar's other items: the chosen period would be cut in half.
    <span className="inline-flex shrink-0">
      <Select label="Time range" value={value} onChange={(e) => onChange(e.target.value as Range)} className="sm:hidden">
        {(Object.keys(RANGES) as Range[]).map((r) => (
          <option key={r} value={r}>{LABEL[r]}</option>
        ))}
      </Select>
    <div
      role="group"
      aria-label="Time range"
      className="hidden shrink-0 rounded-md bg-foreground/[0.04] p-0.5 sm:inline-flex"
    >
      {(Object.keys(RANGES) as Range[]).map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={r === value}
          onClick={() => onChange(r)}
          className={cn(
            "min-h-11 rounded-sm px-3 sm:h-6 sm:min-h-0 sm:px-2 text-xs font-medium tabular-nums outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            r === value ? SELECTED_FILL : "text-muted-foreground hover:text-foreground",
          )}
        >
          {LABEL[r]}
        </button>
      ))}
    </div>
    </span>
  );
}
