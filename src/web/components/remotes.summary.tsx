import { Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import { REMOTE_FILTERS, type RemoteFilter, type RemotesSummary } from "@/lib/remotes.view.ts";

/** The four numbers on top of the page; blockers turn red when there are any. */
export function RemotesSummaryStrip({ summary }: { summary: RemotesSummary }) {
  const cell = (label: string, value: number, bad = false) => (
    <div className="flex min-w-0 flex-col rounded-lg border bg-card px-3 py-2">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-xl font-semibold tabular-nums", bad && value > 0 && "text-tone-danger-fg")}>{value}</dd>
    </div>
  );
  return (
    <dl aria-label="Summary" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {cell(summary.remotes === 1 ? "Remote" : "Remotes", summary.remotes)}
      {cell("Online", summary.online)}
      {cell("Unread reports", summary.unread)}
      {cell("Blockers", summary.blockers, true)}
    </dl>
  );
}

/** Sticky bar under the top bar: search, the All / Online / Needs attention chips and Add. */
export function RemotesFilterBar(p: { query: string; onQuery: (q: string) => void; filter: RemoteFilter; onFilter: (f: RemoteFilter) => void; onAdd: () => void; shown: number; total: number; /** Remotes that need attention: the count on that chip. */ attention: number }) {
  return (
    <div role="search" className="sticky top-12 z-20 -mx-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-lg sm:border sm:px-3">
      <label className="relative min-w-0 flex-1 basis-48">
        <span className="sr-only">Search remotes</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={p.query} onChange={(e) => p.onQuery(e.target.value)} placeholder="Search name, address or version" className="h-hit pl-8 max-sm:h-touch" autoComplete="off" />
      </label>
      <div role="group" aria-label="Filter remotes" className="flex flex-wrap gap-1">
        {REMOTE_FILTERS.map((f) => (
          <Button key={f.id} type="button" size="sm" variant="ghost" aria-pressed={p.filter === f.id} className={cn("max-sm:min-h-11", p.filter === f.id && SELECTED_BUTTON)} onClick={() => p.onFilter(f.id)}>{f.label}{f.id === "attention" && p.attention > 0 && <span className="ml-1 rounded-full bg-tone-warning-bg px-1.5 text-[11px] leading-4 font-medium text-tone-warning-fg tabular-nums">{p.attention}</span>}</Button>
        ))}
      </div>
      <span role="status" className="text-xs text-muted-foreground tabular-nums">{p.shown === p.total ? `${p.total}` : `${p.shown} of ${p.total}`}</span>
      <Button type="button" size="sm" className="max-sm:min-h-11" onClick={p.onAdd}><Plus aria-hidden />Add remote</Button>
    </div>
  );
}
