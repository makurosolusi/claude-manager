import { useState } from "react";
import { Upload } from "lucide-react";
import type { MarketsResponse } from "../../server/market.types.ts";
import { PublishDialog } from "@/components/market.publish.dialog.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { badgeOf, publishedPath, type PublishedResponse, type PublishTarget } from "@/lib/market.publish.ts";
import { MARKET_API } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.publish.words.ts";

/** The badge for a published agent or division; nothing when it was never published from here. */
export function PublishedBadgeView({ data, target }: { data: PublishedResponse | undefined; target: PublishTarget }) {
  const item = data?.items.find((i) => i.kind === target.kind && i.local === target.local);
  const b = badgeOf(item);
  if (!b || !item) return null;
  return <a href={item.url} target="_blank" rel="noreferrer" className="rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"><ToneBadge tone={b.tone} icon={Upload}>{b.label}</ToneBadge></a>;
}

/**
 * "Publish to market" (agent) or "Publish division" with its badge. Shown only with a market added and a writable dashboard;
 * without a token the button says where to add one instead of opening a flow that would stop at the market's check.
 */
export function PublishControl({ target, write }: { target: PublishTarget; write: boolean }) {
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const markets = useApi<MarketsResponse>(`${MARKET_API}/markets`, {}, tick);
  const list = markets.data?.markets ?? [];
  const { local } = useDashboardPlace(); // publishing is refused on a remote dashboard, so no button there
  const published = useApi<PublishedResponse>(list.length ? publishedPath(list[0]!.url) : null, {}, tick);
  if (!list.length) return null;
  const hasToken = list.some((m) => m.token.set);
  const label = target.kind === "agent" ? SAY().publishAgent : SAY().publishDivision;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <PublishedBadgeView data={published.data} target={target} />
      {write && local !== false && (hasToken
        ? <Button variant="outline" onClick={() => setOpen(true)}><Upload aria-hidden />{label}</Button>
        : <a href="#/settings/market" className="text-sm text-muted-foreground underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{SAY().addToken}</a>)}
      {open && <PublishDialog open target={target} markets={list} onClose={() => setOpen(false)} onDone={() => setTick((t) => t + 1)} />}
    </div>
  );
}
