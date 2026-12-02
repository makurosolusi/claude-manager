import { useState, type ReactNode } from "react";
import { ArrowLeft, Store, WifiOff } from "lucide-react";
import type { AgentCard, CatalogueResponse, DetailResponse, InstalledResponse, MarketsResponse } from "../../server/market.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { MarketCard } from "@/components/market.card.tsx";
import { MarketDetail } from "@/components/market.detail.tsx";
import { MarketActions } from "@/components/market.hire.dialog.tsx";
import { InstalledTab } from "@/components/market.installed.tab.tsx";
import { AddMarket, MarketsTab } from "@/components/market.markets.tab.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useWriteMode, type Notice } from "@/lib/agent.write.ts";
import { getJson, useApi } from "@/lib/api.client.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { MARKET_API, MARKET_PATH, MARKET_SORTS, MARKET_TABS, agentApiPath, hireBlockedReason, isMarketTab } from "@/lib/market.view.ts";
import type { PageProps } from "@/lib/page.props.ts";

const SELECT = "h-9 max-sm:min-h-11 rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30";

/** Banner for a market that did not answer: the grid below is the last copy we have. */
export const StaleBanner = () => (
  <p role="status" className="flex items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
    <WifiOff aria-hidden className="size-4 shrink-0" />The market did not answer. Showing the last copy we have; hiring a cached version still works.
  </p>
);

interface GridProps { items: AgentCard[]; market: string; stale: boolean; filtered: boolean; next: string | null; busy: boolean; onMore: () => void }

/** The catalogue grid with its empty state, stale banner and "Load more". */
export function Catalogue({ items, market, stale, filtered, next, busy, onMore }: GridProps) {
  return (
    <div className="flex flex-col gap-3">
      {stale && <StaleBanner />}
      {items.length === 0
        ? <p className="text-sm text-muted-foreground">{filtered ? "No agents match these filters." : "This market lists no agents yet."}</p>
        : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{items.map((c) => <li key={c.id}><MarketCard card={c} market={market} /></li>)}</ul>}
      {next && <Button variant="outline" className="self-center" disabled={busy} onClick={onMore}>{busy ? "Loading…" : "Load more"}</Button>}
    </div>
  );
}

const Err = ({ what, error }: { what: string; error: Error }) => <p role="alert" className="text-sm text-tone-danger-fg">Could not load {what}: {error.message}</p>;

interface BrowseProps { market: string; params: URLSearchParams; dataVersion: number }

function Browse({ market, params, dataVersion }: BrowseProps) {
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
  const categories = [...new Set([...items.map((c) => c.category), ...(category ? [category] : [])])].sort();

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

  return (
    <div className="flex flex-col gap-3">
      <form role="search" className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); location.hash = withParams(route, { q: String(new FormData(e.currentTarget).get("q") ?? "").trim() }); }}>
        <Input key={q} name="q" type="search" defaultValue={q} placeholder="Search agents" aria-label="Search agents" className="w-full sm:w-64" />
        <select aria-label="Category" className={SELECT} value={category} onChange={(e) => { location.hash = withParams(route, { category: e.target.value }); }}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label="Sort" className={SELECT} value={sort} onChange={(e) => { location.hash = withParams(route, { sort: e.target.value }); }}>
          {MARKET_SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <Button type="submit" variant="outline">Search</Button>
      </form>
      {first.loading && !first.data && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {first.error && !first.data && <Err what="the catalogue" error={first.error} />}
      {moreError && <Err what="more agents" error={moreError} />}
      {first.data && <Catalogue items={items} market={market} stale={first.data.stale} filtered={!!(q || category)} next={next} busy={busy} onMore={() => void loadMore()} />}
    </div>
  );
}

interface DetailProps { market: string; id: string; write: boolean; etag: string; installed: InstalledResponse | undefined; dataVersion: number; onNotice: (n: Notice) => void; reload: () => void }

function Detail({ market, id, write, etag, installed, dataVersion, onNotice, reload }: DetailProps) {
  const { data, error, loading } = useApi<DetailResponse>(agentApiPath(id), { market }, dataVersion);
  const back = <a href={hashHref(MARKET_PATH, { market })} className="inline-flex min-h-11 items-center gap-1 self-start text-sm underline"><ArrowLeft aria-hidden className="size-4" />Back to Browse</a>;
  const row = data?.installed ? installed?.items.find((i) => i.name === data.installed!.name) : undefined;
  return (
    <div className="flex flex-col gap-3">
      {back}
      {loading && !data && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {error && !data && <Err what="this agent" error={error} />}
      {data && <MarketDetail detail={data} actions={write && (
        <MarketActions id={id} market={market} installed={data.installed ? { name: data.installed.name, update: data.installed.update } : null} edited={row?.edited ?? false} blockedReason={hireBlockedReason(data.revoked, data.agent.latestVersion)} etag={etag} onNotice={onNotice} onReload={reload} />
      )} />}
    </div>
  );
}

/** Market: browse the agents of the markets you trust, hire, update and fire them. */
export function MarketPage({ dataVersion, params }: Pick<PageProps, "dataVersion" | "params">) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const tick = dataVersion + retry;
  const write = useWriteMode();
  const [notice, setNotice] = useState<Notice | null>(null);
  const markets = useApi<MarketsResponse>(`${MARKET_API}/markets`, {}, tick);
  const installed = useApi<InstalledResponse>(`${MARKET_API}/installed`, {}, tick);
  const tabParam = params.get("tab");
  const tab = isMarketTab(tabParam) ? tabParam : "browse";
  const list = markets.data?.markets ?? [];
  const market = list.find((m) => m.name === params.get("market"))?.name ?? list[0]?.name;
  const agent = params.get("agent");
  const etag = markets.data?.etag ?? "";
  const route = { path: MARKET_PATH, params };
  const readOnly = write === false;

  let body: ReactNode;
  if (tab === "markets") body = <MarketsTab markets={list} etag={etag} write={write === true} onNotice={setNotice} onReload={reload} />;
  else if (tab === "installed") body = installed.data ? <InstalledTab items={installed.data.items} etag={etag} write={write === true} onNotice={setNotice} onReload={reload} /> : installed.error ? <Err what="installed agents" error={installed.error} /> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  else if (!markets.data) body = markets.error ? <Err what="markets" error={markets.error} /> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  else if (!market) body = (
    <div className="flex flex-col items-start gap-3 text-sm text-muted-foreground">
      <p>No market yet. Add a market URL to browse and hire agents.</p>
      {write === true && <AddMarket etag={etag} onNotice={setNotice} onReload={reload} />}
    </div>
  );
  else if (agent) body = <Detail market={market} id={agent} write={write === true} etag={etag} installed={installed.data} dataVersion={tick} onNotice={setNotice} reload={reload} />;
  else body = <Browse market={market} params={params} dataVersion={tick} />;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Market" icon={Store}
        description="Agents from markets you trust. Every agent is signature-checked and previewed before you hire it."
        actions={<>
          {readOnly && <ReadOnlyBadge />}
          {list.length > 0 && (
            <select aria-label="Market" className={SELECT} value={market} onChange={(e) => { location.hash = withParams(route, { market: e.target.value, agent: undefined }); }}>
              {list.map((m) => <option key={m.url} value={m.name}>{m.name}</option>)}
            </select>
          )}
        </>}
      />
      <nav aria-label="Market sections" className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
        {MARKET_TABS.map((t) => (
          <a key={t.id} href={hashHref(MARKET_PATH, { tab: t.id === "browse" ? undefined : t.id, market })} aria-current={t.id === tab ? "page" : undefined}
            className={`flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring ${t.id === tab ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {t.label}{t.id === "installed" && installed.data?.items.some((i) => i.update || i.revoked) && <span className="ml-1.5 text-tone-warning-fg" title="Needs attention">●<span className="sr-only"> needs attention</span></span>}
          </a>
        ))}
      </nav>
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {body}
    </div>
  );
}
