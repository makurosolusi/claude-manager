import { useEffect, useState } from "react";
import { ArrowDownUp, SearchX, Search, WifiOff } from "lucide-react";
import type { AgentCard, CatalogueResponse } from "../../server/market.types.ts";
import { CardSkeleton, MarketCard } from "@/components/market.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getJson, useApi } from "@/lib/api.client.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { categoriesOf, MARKET_API, MARKET_PATH, MARKET_SORTS } from "@/lib/market.view.ts";

const SKELETONS = 6;
/** Pause after the last keystroke before the search runs. */
export const SEARCH_DEBOUNCE_MS = 300;
const CHIP = "inline-flex min-h-9 shrink-0 items-center rounded-full border px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

/** Banner for a market that did not answer: the grid below is the last copy we have. */
export const StaleBanner = () => (
  <p role="status" className="flex items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
    <WifiOff aria-hidden className="size-4 shrink-0" />The market did not answer. Showing the last copy we have; hiring a cached version still works.
  </p>
);

export const Err = ({ what, error }: { what: string; error: Error }) => <p role="alert" className="text-sm text-tone-danger-fg">Could not load {what}: {error.message}</p>;

interface GridProps {
  items: AgentCard[]; market: string; stale: boolean; q: string; filtered: boolean; next: string | null; busy: boolean; onMore: () => void;
  onHire?: (c: AgentCard) => void; hiring?: string | null;
}

/** The catalogue grid with its empty states, stale banner and "Load more". */
export function Catalogue({ items, market, stale, q, filtered, next, busy, onMore, onHire, hiring }: GridProps) {
  return (
    <div className="flex flex-col gap-4">
      {stale && <StaleBanner />}
      {items.length === 0
        ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-10 text-center">
              <SearchX aria-hidden className="size-8 text-muted-foreground" />
              <p className="font-medium">{filtered ? (q ? `No agents match “${q}”` : "No agents match these filters") : "This market lists no agents yet"}</p>
              {filtered && <><p className="text-sm text-muted-foreground">Try a shorter search or another category.</p><a className="inline-flex min-h-11 items-center text-sm underline" href={hashHref(MARKET_PATH, { market })}>Clear search and filters</a></>}
            </div>
          )
        : <ul aria-label="Agents" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{items.map((c) => <li key={c.id}><MarketCard card={c} market={market} onHire={onHire} hiring={hiring === c.id} /></li>)}</ul>}
      {next && <Button variant="outline" className="self-center max-sm:min-h-11" disabled={busy} onClick={onMore}>{busy ? "Loading…" : "Load more"}</Button>}
    </div>
  );
}

interface BrowseProps { market: string; params: URLSearchParams; dataVersion: number; onHire?: (c: AgentCard) => void; hiring?: string | null }

/** Search field with a Search button; typing searches after `SEARCH_DEBOUNCE_MS`, Enter or the button searches at once. */
export function SearchBox({ q, onSearch, what = "agents" }: { q: string; onSearch: (q: string) => void; /** Plural noun in the placeholder and label. */ what?: string }) {
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => onSearch(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
    // Only the typed text restarts the timer: `q` and `onSearch` change when the search it fired lands (so they are left out of the deps).
  }, [text]);
  return (
    <form role="search" className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onSearch(text.trim()); }}>
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted-foreground" />
        <input name="q" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Search ${what} by name, skill or author`} aria-label={`Search ${what}`}
          className="h-12 w-full rounded-xl border border-input bg-card pr-4 pl-11 text-base shadow-xs outline-hidden placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/30" />
      </div>
      <Button type="submit" className="h-12 rounded-xl px-5 max-sm:min-h-11">Search</Button>
    </form>
  );
}

/** Search, category chips, sort and the paged grid of one market. Filters live in the URL so Back and links keep them. */
export function Browse({ market, params, dataVersion, onHire, hiring }: BrowseProps) {
  const q = params.get("q") ?? "", category = params.get("category") ?? "", sort = params.get("sort") ?? "downloads";
  const key = [market, q, category, sort].join("\n");
  const first = useApi<CatalogueResponse>(`${MARKET_API}/agents`, { market, q: q || undefined, category: category || undefined, sort }, dataVersion);
  const [more, setMore] = useState<{ key: string; items: AgentCard[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<Error | null>(null);
  const extra = more?.key === key ? more : null;
  const route = { path: MARKET_PATH, params };
  const items = [...(first.data?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.next : (first.data?.nextCursor ?? null);
  const go = (patch: Record<string, string | undefined>) => { location.hash = withParams(route, { agent: undefined, ...patch }); };

  async function loadMore() {
    setBusy(true);
    setMoreError(null);
    try {
      const page = await getJson<CatalogueResponse>(`${MARKET_API}/agents`, { market, q: q || undefined, category: category || undefined, sort, cursor: next ?? undefined });
      setMore({ key, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (err) {
      setMoreError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setBusy(false);
    }
  }

  const chip = (value: string, label: string) => (
    <button key={value || "all"} type="button" aria-pressed={category === value} onClick={() => go({ category: value || undefined })}
      className={`${CHIP} ${category === value ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}>{label}</button>
  );
  return (
    <div className="flex flex-col gap-4">
      <SearchBox q={q} onSearch={(v) => go({ q: v || undefined })} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Category" className="-mx-4 flex min-w-0 flex-1 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
          {chip("", "All")}
          {categoriesOf(items, category).map((c) => chip(c, c))}
        </div>
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <ArrowDownUp aria-hidden className="size-4" /><span className="sr-only sm:not-sr-only">Sort</span>
          <select aria-label="Sort" className="h-9 rounded-md border border-input bg-transparent px-2 text-sm text-foreground max-sm:min-h-11 dark:bg-input/30" value={sort} onChange={(e) => go({ sort: e.target.value === "downloads" ? undefined : e.target.value })}>
            {MARKET_SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </div>
      {first.loading && !first.data && <div role="status" aria-label="Loading agents" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: SKELETONS }, (_, i) => <CardSkeleton key={i} />)}</div>}
      {first.error && !first.data && <Err what="the catalogue" error={first.error} />}
      {moreError && <Err what="more agents" error={moreError} />}
      {first.data && <Catalogue items={items} market={market} stale={first.data.stale} q={q} filtered={!!(q || category)} next={next} busy={busy} onMore={() => void loadMore()} onHire={onHire} hiring={hiring} />}
    </div>
  );
}
