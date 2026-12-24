import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { FILTERS, type RequestFilter } from "@/lib/requests.filter.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { SELECTED } from "@/lib/selected.style.ts";

/** One chip per state that has requests, with its count; pressing the chosen one goes back to all. */
export function FilterChips({ counts, filter, onPick }: { counts: Record<RequestFilter, number>; filter: RequestFilter; onPick: (f: RequestFilter) => void }) {
  const t = REQUEST_WORDS();
  return (
    <div role="group" aria-label={t.filterLabel} className="flex min-w-0 flex-wrap gap-1">
      {FILTERS.filter((f) => f === "all" || f === filter || counts[f] > 0).map((f) => (
        <button key={f} type="button" aria-pressed={f === filter} onClick={() => onPick(f === filter ? "all" : f)} className={cn("inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs max-sm:min-h-11 max-sm:px-3", f === filter ? SELECTED : "text-muted-foreground hover:bg-surface-hover", FOCUS)}>
          {t.filters[f]}
          {f !== "all" && <span className="tabular-nums">{fmtInt(counts[f])}</span>}
        </button>
      ))}
    </div>
  );
}
