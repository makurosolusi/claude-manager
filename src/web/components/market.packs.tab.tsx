import { useState } from "react";
import { Layers, SearchX, UserPlus, Users } from "lucide-react";
import type { PackCard, PackListView } from "../../server/market.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { Err, SearchBox } from "@/components/market.browse.tsx";
import { CardSkeleton, RiskBadge } from "@/components/market.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getJson, isNotFound, useApi } from "@/lib/api.client.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { MARKET_API, MARKET_PATH } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.words.ts";
import { SAY as PACK_SAY } from "@/lib/market.publish.words.ts";

const SKELETONS = 6;

/** One pack card: the title links to its detail; Hire sits above that link so no controls nest. */
export function PackCardView({ card, market, onHire }: { card: PackCard; market: string; onHire?: (c: PackCard) => void }) {
  return (
    <article className="group relative flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground transition-shadow focus-within:ring-2 focus-within:ring-ring hover:shadow-md">
      <div className="flex items-start gap-3">
        <span className="relative shrink-0"><AgentAvatar role="manager" manager size={52} decorative /><span aria-hidden className="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full border bg-card text-muted-foreground"><Layers className="size-3.5" /></span></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="truncate text-base font-semibold">
            <a href={hashHref(MARKET_PATH, { tab: "divisions", market, pack: card.id })} className="outline-hidden after:absolute after:inset-0 after:rounded-xl after:content-[''] max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{card.name}</a>
          </h3>
          <p className="truncate text-xs text-muted-foreground">{card.author.handle}</p>
        </div>
      </div>
      <p className="line-clamp-2 min-h-10 text-sm text-muted-foreground">{card.purpose}</p>
      <div className="flex flex-wrap gap-1">
        <ToneBadge icon={Users}>{PACK_SAY().members(card.members)}</ToneBadge>
        <RiskBadge tools={card.tools} />
        {card.installed && <ToneBadge tone="success">{PACK_SAY().hiredV(card.installed.version)}</ToneBadge>}
      </div>
      {onHire && (
        <div className="mt-auto flex justify-end border-t pt-3">
          <Button size="sm" aria-label={PACK_SAY().hireAria(card.name)} onClick={() => onHire(card)} className="relative z-10 max-sm:min-h-11"><UserPlus aria-hidden />{PACK_SAY().hire}</Button>
        </div>
      )}
    </article>
  );
}

/** The grid of packs, or its empty states. */
export function PackGrid({ items, q, market, onHire }: { items: PackCard[]; q: string; market: string; onHire?: (c: PackCard) => void }) {
  if (items.length === 0) {
    return (
      <EmptyState icon={SearchX} title={q ? PACK_SAY().noMatch(q) : PACK_SAY().none} action={q ? { label: PACK_SAY().clearSearch, href: hashHref(MARKET_PATH, { tab: "divisions", market }) } : undefined} />
    );
  }
  return <ul aria-label="Divisions" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{items.map((c) => <li key={c.id}><PackCardView card={c} market={market} onHire={onHire} /></li>)}</ul>;
}

interface Props { market: string; params: URLSearchParams; dataVersion: number; onHire?: (c: PackCard) => void }

/** Market's Divisions tab: search and a paged grid of packs; `q` lives in the URL like Browse. */
export function PacksTab({ market, params, dataVersion, onHire }: Props) {
  const q = params.get("q") ?? "";
  const first = useApi<PackListView>(`${MARKET_API}/packs`, { market, q: q || undefined }, dataVersion);
  const [more, setMore] = useState<{ key: string; items: PackCard[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<Error | null>(null);
  const key = `${market}\n${q}`;
  const extra = more?.key === key ? more : null;
  const items = [...(first.data?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.next : (first.data?.nextCursor ?? null);

  async function loadMore() {
    setBusy(true);
    setMoreError(null);
    try {
      const page = await getJson<PackListView>(`${MARKET_API}/packs`, { market, q: q || undefined, cursor: next ?? undefined });
      setMore({ key, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (err) {
      setMoreError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setBusy(false);
    }
  }

  return <PacksView state={first} items={items} next={next} busy={busy} moreError={moreError} q={q} market={market} onHire={onHire} onMore={() => void loadMore()}
    onSearch={(v) => { location.hash = withParams({ path: MARKET_PATH, params }, { q: v || undefined, pack: undefined }); }} />;
}

interface ViewProps {
  state: { data: PackListView | undefined; error: Error | undefined; loading: boolean };
  items: PackCard[]; next: string | null; busy: boolean; moreError: Error | null; q: string; market: string;
  onHire?: (c: PackCard) => void; onMore: () => void; onSearch: (q: string) => void;
}

/** What the Divisions tab shows for a list state: skeletons, the "no divisions yet" state of an older market, errors, grid and Load more. */
export function PacksView({ state: first, items, next, busy, moreError, q, market, onHire, onMore, onSearch }: ViewProps) {
  if (first.error && !first.data && isNotFound(first.error)) {
    return <p role="status" className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">{PACK_SAY().noOffer}. {PACK_SAY().stillBrowse}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <SearchBox q={q} what={SAY().divisionsNoun} onSearch={onSearch} />
      {first.loading && !first.data && <div role="status" aria-label={PACK_SAY().loadingDivisions} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: SKELETONS }, (_, i) => <CardSkeleton key={i} />)}</div>}
      {first.error && !first.data && <Err what={PACK_SAY().divisions} error={first.error} />}
      {moreError && <Err what={PACK_SAY().moreDivisions} error={moreError} />}
      {first.data && <PackGrid items={items} q={q} market={market} onHire={onHire} />}
      {next && <Button variant="outline" className="self-center max-sm:min-h-11" disabled={busy} onClick={onMore}>{busy ? PACK_SAY().loading : PACK_SAY().loadMore}</Button>}
    </div>
  );
}
