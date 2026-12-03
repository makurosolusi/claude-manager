import { useState, type ReactNode } from "react";
import { ArrowLeft, Compass, Layers, PackageCheck, Store } from "lucide-react";
import type { AgentCard, DetailResponse, InstalledResponse, LocalMarketResponse, MarketsResponse, MarketView } from "../../server/market.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { MarketActions } from "@/components/market.actions.tsx";
import { AddMarketButton } from "@/components/market.add.dialog.tsx";
import { Browse, Err } from "@/components/market.browse.tsx";
import { MarketDetail } from "@/components/market.detail.tsx";
import { HireDialog, type Hired, type HireTarget } from "@/components/market.hire.flow.tsx";
import { InstalledTab } from "@/components/market.installed.tab.tsx";
import { MarketsTab } from "@/components/market.markets.tab.tsx";
import { HiredToast } from "@/components/market.toast.tsx";
import { PackDetail } from "@/components/market.pack.detail.tsx";
import { PackHireDialog, PackHiredNotice, type PackHired, type PackTarget } from "@/components/market.pack.hire.dialog.tsx";
import { PacksTab } from "@/components/market.packs.tab.tsx";
import { MarketWelcome } from "@/components/market.welcome.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useWriteMode, type Notice } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { MARKET_API, MARKET_PATH, MARKET_TABS, agentApiPath, detailTabOf, hireBlockedReason, isMarketTab, pickMarketView } from "@/lib/market.view.ts";
import type { PageProps } from "@/lib/page.props.ts";

const TAB_ICON = { browse: Compass, divisions: Layers, installed: PackageCheck, markets: Store } as const;
const Loading = () => <p role="status" className="text-sm text-muted-foreground">Loading…</p>;

interface DetailProps {
  market: MarketView; id: string; params: URLSearchParams; write: boolean; etag: string; installed: InstalledResponse | undefined; dataVersion: number;
  onNotice: (n: Notice) => void; onHired: (h: Hired) => void; reload: () => void;
}

function Detail({ market, id, params, write, etag, installed, dataVersion, onNotice, onHired, reload }: DetailProps) {
  const { data, error, loading } = useApi<DetailResponse>(agentApiPath(id), { market: market.name }, dataVersion);
  const row = data?.installed ? installed?.items.find((i) => i.name === data.installed!.name) : undefined;
  return (
    <div className="flex flex-col gap-3">
      <a href={withParams({ path: MARKET_PATH, params }, { agent: undefined, section: undefined })} className="inline-flex min-h-11 items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />Back to {market.name}
      </a>
      {loading && !data && <Loading />}
      {error && !data && <Err what="this agent" error={error} />}
      {data && (
        <MarketDetail
          detail={data} market={market} tab={detailTabOf(params.get("section"))}
          tabHref={(t) => withParams({ path: MARKET_PATH, params }, { section: t === "overview" ? undefined : t })}
          actions={write && (
            <MarketActions id={id} market={market.name} installed={data.installed ? { name: data.installed.name, update: data.installed.update } : null} edited={row?.edited ?? false}
              blockedReason={hireBlockedReason(data.revoked, data.agent.latestVersion)} etag={etag} onNotice={onNotice} onReload={reload} onHired={onHired} />
          )}
        />
      )}
    </div>
  );
}

/** Market: an app-store view of the agents in the markets you trust; browse, preview, hire, update and fire them. */
export function MarketPage({ dataVersion, params }: Pick<PageProps, "dataVersion" | "params">) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const tick = dataVersion + retry;
  const write = useWriteMode();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [hired, setHired] = useState<Hired | null>(null);
  const [hiring, setHiring] = useState<HireTarget | null>(null);
  const [hiringPack, setHiringPack] = useState<PackTarget | null>(null);
  const [packHired, setPackHired] = useState<PackHired | null>(null);
  const markets = useApi<MarketsResponse>(`${MARKET_API}/markets`, {}, tick);
  const installed = useApi<InstalledResponse>(`${MARKET_API}/installed`, {}, tick);
  const list = markets.data?.markets ?? [];
  const firstRun = !!markets.data && list.length === 0;
  const local = useApi<LocalMarketResponse>(firstRun ? `${MARKET_API}/local` : null, {}, retry);
  const tabParam = params.get("tab");
  const tab = isMarketTab(tabParam) ? tabParam : "browse";
  const market = pickMarketView(list, params.get("market"), params.get("host"));
  const agent = params.get("agent");
  const etag = markets.data?.etag ?? "";
  const route = { path: MARKET_PATH, params };
  const canWrite = write === true;
  const attention = installed.data?.items.filter((i) => i.update || i.revoked).length ?? 0;
  const onHire = canWrite && market ? (c: AgentCard) => setHiring({ market: market.name, id: c.id }) : undefined;

  let body: ReactNode;
  if (tab === "markets") body = markets.data ? <MarketsTab markets={list} etag={etag} write={canWrite} onNotice={setNotice} onReload={reload} /> : markets.error ? <Err what="markets" error={markets.error} /> : <Loading />;
  else if (tab === "installed") body = installed.data ? <InstalledTab items={installed.data.items} markets={list} etag={etag} write={canWrite} onNotice={setNotice} onReload={reload} /> : installed.error ? <Err what="installed agents" error={installed.error} /> : <Loading />;
  else if (!markets.data) body = markets.error ? <Err what="markets" error={markets.error} /> : <Loading />;
  else if (!market) body = local.loading && !local.data ? <Loading /> : <MarketWelcome local={local.data ?? null} write={canWrite} etag={etag} onNotice={setNotice} onReload={reload} />;
  else if (tab === "divisions") {
    const pack = params.get("pack");
    const hirePack = canWrite ? (id: string, name: string) => setHiringPack({ market: market.name, id, name }) : undefined;
    body = pack
      ? <PackDetail market={market.name} id={pack} params={params} dataVersion={tick} write={canWrite} onHire={(id, name) => hirePack?.(id, name)} />
      : <PacksTab market={market.name} params={params} dataVersion={tick} onHire={hirePack && ((c) => hirePack(c.id, c.name))} />;
  }
  else if (agent) body = <Detail market={market} id={agent} params={params} write={canWrite} etag={etag} installed={installed.data} dataVersion={tick} onNotice={setNotice} onHired={setHired} reload={reload} />;
  else body = <Browse market={market.name} params={params} dataVersion={tick} onHire={onHire} hiring={hiring?.id ?? null} />;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Market" icon={Store}
        description="Agents from markets you trust. Every agent is signature-checked and previewed before you hire it."
        actions={<>
          {write === false && <ReadOnlyBadge />}
          {list.length > 1 && (
            <select aria-label="Market" className="h-9 rounded-md border border-input bg-transparent px-2 text-sm max-sm:min-h-11 dark:bg-input/30" value={market?.name}
              onChange={(e) => { location.hash = withParams(route, { market: e.target.value, host: undefined, agent: undefined, section: undefined, q: undefined, category: undefined }); }}>
              {list.map((m) => <option key={m.url} value={m.name}>{m.name}</option>)}
            </select>
          )}
          {canWrite && list.length > 0 && tab !== "markets" && <AddMarketButton etag={etag} onNotice={setNotice} onReload={reload} />}
        </>}
      />
      {!firstRun && (
        <nav aria-label="Market sections" className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
          {MARKET_TABS.map((t) => {
            const Icon = TAB_ICON[t.id];
            const count = t.id === "installed" ? installed.data?.items.length : t.id === "markets" ? list.length : undefined;
            return (
              <a key={t.id} href={hashHref(MARKET_PATH, { tab: t.id === "browse" ? undefined : t.id, market: market?.name })} aria-current={t.id === tab ? "page" : undefined}
                className={`flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring ${t.id === tab ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                <Icon aria-hidden className="size-4" />{t.label}
                {count !== undefined && count > 0 && <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{count}</span>}
                {t.id === "installed" && attention > 0 && <span className="size-2 rounded-full bg-tone-warning-fg" title="Needs attention"><span className="sr-only">{attention} need attention</span></span>}
              </a>
            );
          })}
        </nav>
      )}
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {body}
      {canWrite && <HireDialog target={hiring} etag={etag} onClose={() => setHiring(null)} onHired={setHired} onNotice={setNotice} onReload={reload} />}
      {canWrite && <PackHireDialog target={hiringPack} etag={etag} onClose={() => setHiringPack(null)} onHired={setPackHired} onReload={reload} />}
      <PackHiredNotice hired={packHired} onClose={() => setPackHired(null)} />
      <HiredToast hired={hired} onClose={() => setHired(null)} />
    </div>
  );
}
