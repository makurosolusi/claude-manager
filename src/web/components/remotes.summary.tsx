import { Plus } from "lucide-react";
import { FilterChips } from "@/components/filter.chips.tsx";
import { StatStrip } from "@/components/kpi.card.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import type { RemoteFilter, RemotesSummary } from "@/lib/remotes.view.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

/**
 * The numbers on top of the page, each a filter of the list; nothing without a remote. A trouble count at zero is left out,
 * blockers turn red, and a tile with nothing to narrow is plain text.
 */
export function RemotesSummaryStrip({ summary, stale, filter, onFilter, searching, onClear }: { summary: RemotesSummary; /** Not read again on this visit yet: who is online is not said. */ stale?: boolean; filter: RemoteFilter; onFilter: (f: RemoteFilter) => void; /** A search is typed. */ searching: boolean; /** Back to the whole list. */ onClear: () => void }) {
  if (!summary.remotes) return null;
  const t = REMOTES_SAY();
  const tile = (value: RemoteFilter, label: string, n: number) => {
    const on = filter === value;
    return { label, value: n, pressed: n > 0 || on ? on : undefined, onClick: n > 0 || on ? () => onFilter(on ? "all" : value) : undefined };
  };
  return (
    <StatStrip label={t.summary} items={[
      { label: t.remote(summary.remotes), value: summary.remotes, onClick: filter !== "all" || searching ? onClear : undefined },
      { ...tile("online", t.online, summary.online), ...(stale && { value: <span className="text-sm font-normal text-muted-foreground">{notChecked()}</span> }) },
      ...(summary.unread > 0 || filter === "unread" ? [tile("unread", t.unreadReports, summary.unread)] : []),
      ...(summary.blockers > 0 || filter === "blocked" ? [{ ...tile("blocked", t.blockers, summary.blockers), tone: summary.blockers > 0 ? "danger" as const : undefined }] : []),
    ]} />
  );
}

/** Sticky bar under the top bar: search, the All / Online / Needs attention chips and Add. */
export function RemotesFilterBar(p: { query: string; onQuery: (q: string) => void; filter: RemoteFilter; onFilter: (f: RemoteFilter) => void; onAdd: () => void; shown: number; total: number; /** Left out while it is not checked yet. */ online: number | undefined; /** Remotes that need attention: the count on that chip. */ attention: number }) {
  const t = REMOTES_SAY();
  return (
    <div role="search" className="sticky top-12 z-20 -mx-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-lg sm:border sm:px-3">
      <SearchField value={p.query} onChange={p.onQuery} label={t.search} placeholder={t.searchHint} className="flex-1 basis-48" />
      <FilterChips<RemoteFilter> label={t.filter} value={p.filter} onChange={p.onFilter} allValue="all"
        options={[{ value: "all", label: t.all, count: p.total }, { value: "online", label: t.online, count: p.online }, { value: "attention", label: t.attention, count: p.attention },
          // A tile's filter shows as a chip while it is on, so the narrowed list says why.
          ...(p.filter === "unread" ? [{ value: "unread" as const, label: t.unreadReports }] : p.filter === "blocked" ? [{ value: "blocked" as const, label: t.blockers }] : [])]} />
      <span role="status" className="text-xs text-muted-foreground tabular-nums">{p.shown === p.total ? `${p.total}` : t.shownOf(p.shown, p.total)}</span>
      <Button type="button" size="sm" className="max-sm:min-h-11" onClick={p.onAdd}><Plus aria-hidden />{t.add}</Button>
    </div>
  );
}
