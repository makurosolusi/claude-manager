import type { InstalledView } from "../../server/market.types.ts";
import { RevokedBanner } from "@/components/market.detail.tsx";
import { MarketActions } from "@/components/market.hire.dialog.tsx";
import { MarketIcon } from "@/components/market.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { MARKET_PATH } from "@/lib/market.view.ts";

interface Props { items: InstalledView[]; etag: string; write: boolean; onNotice: (n: Notice) => void; onReload: () => void }

/** Agents of the pool that came from a market, with update, revoked, edited and disabled state. */
export function InstalledTab({ items, etag, write, onNotice, onReload }: Props) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Nothing hired from a market yet. Open Browse and hire an agent.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {items.map((i) => (
        <li key={i.name} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-center gap-3">
            <MarketIcon id={i.id} size={40} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="truncate text-base font-semibold">{i.name}</p>
              <p className="truncate text-xs text-muted-foreground">{i.id} · v{i.version}{i.market ? ` · ${i.market.name}` : ""}</p>
              <span className="flex flex-wrap gap-1">
                {i.update && <ToneBadge tone="warning">Update to v{i.latest}</ToneBadge>}
                {i.revoked && <ToneBadge tone="danger">Revoked</ToneBadge>}
                {i.edited && <ToneBadge tone="warning">Edited</ToneBadge>}
                {i.disabled && <ToneBadge>Disabled</ToneBadge>}
                {!i.update && !i.revoked && <ToneBadge tone="success">Up to date</ToneBadge>}
              </span>
            </div>
            {i.market && <a className="inline-flex min-h-11 items-center text-sm underline" href={hashHref(MARKET_PATH, { market: i.market.name, agent: i.id })}>Details</a>}
          </div>
          {i.revoked && <RevokedBanner reason={i.revoked.reason} at={i.revoked.at} what={`${i.name}`} />}
          {write && i.market && (
            <div className="flex flex-wrap items-center gap-2">
              <MarketActions id={i.id} market={i.market.name} installed={{ name: i.name, update: i.update }} edited={i.edited} etag={etag} onNotice={onNotice} onReload={onReload} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
