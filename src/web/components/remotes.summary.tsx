import { Plus } from "lucide-react";
import { FilterChips } from "@/components/filter.chips.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { RemoteFilter, RemotesSummary } from "@/lib/remotes.view.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

/** The four numbers on top of the page, nothing without a remote; blockers turn red when there are any. */
export function RemotesSummaryStrip({ summary }: { summary: RemotesSummary }) {
  if (!summary.remotes) return null;
  const t = REMOTES_SAY();
  const cell = (label: string, value: number, bad = false) => (
    <div className="flex min-w-0 flex-col rounded-lg border bg-card px-3 py-2">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-xl font-semibold tabular-nums", bad && value > 0 && "text-tone-danger-fg")}>{value}</dd>
    </div>
  );
  return (
    <dl aria-label={t.summary} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {cell(t.remote(summary.remotes), summary.remotes)}
      {cell(t.online, summary.online)}
      {cell(t.unreadReports, summary.unread)}
      {cell(t.blockers, summary.blockers, true)}
    </dl>
  );
}

/** Sticky bar under the top bar: search, the All / Online / Needs attention chips and Add. */
export function RemotesFilterBar(p: { query: string; onQuery: (q: string) => void; filter: RemoteFilter; onFilter: (f: RemoteFilter) => void; onAdd: () => void; shown: number; total: number; online: number; /** Remotes that need attention: the count on that chip. */ attention: number }) {
  const t = REMOTES_SAY();
  return (
    <div role="search" className="sticky top-12 z-20 -mx-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-lg sm:border sm:px-3">
      <SearchField value={p.query} onChange={p.onQuery} label={t.search} placeholder={t.searchHint} className="flex-1 basis-48" />
      <FilterChips<RemoteFilter> label={t.filter} value={p.filter} onChange={p.onFilter} allValue="all"
        options={[{ value: "all", label: t.all, count: p.total }, { value: "online", label: t.online, count: p.online }, { value: "attention", label: t.attention, count: p.attention }]} />
      <span role="status" className="text-xs text-muted-foreground tabular-nums">{p.shown === p.total ? `${p.total}` : t.shownOf(p.shown, p.total)}</span>
      <Button type="button" size="sm" className="max-sm:min-h-11" onClick={p.onAdd}><Plus aria-hidden />{t.add}</Button>
    </div>
  );
}
