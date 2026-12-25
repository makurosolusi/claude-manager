import { FilterChips as Chips } from "@/components/filter.chips.tsx";
import { FILTERS, type RequestFilter } from "@/lib/requests.filter.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";

/** One chip per state that has requests, with its count; pressing the chosen one goes back to all. */
export function FilterChips({ counts, filter, onPick }: { counts: Record<RequestFilter, number>; filter: RequestFilter; onPick: (f: RequestFilter) => void }) {
  const t = REQUEST_WORDS();
  return <Chips label={t.filterLabel} value={filter} allValue="all" onChange={onPick} options={FILTERS.map((f) => ({ value: f, label: t.filters[f], count: f === "all" ? undefined : counts[f] }))} />;
}
