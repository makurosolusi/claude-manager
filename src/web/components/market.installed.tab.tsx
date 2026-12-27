import { useState } from "react";
import { ArrowUpCircle, Ban, Check, CircleSlash, Download, PackageOpen, Pencil, RefreshCw } from "lucide-react";
import type { InstalledView, MarketView } from "../../server/market.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { ClaudeRowMenu, type RowMenuItem } from "@/components/claude.row.menu.tsx";
import { useMarketChange } from "@/components/market.actions.tsx";
import { RevokedBanner } from "@/components/market.detail.tsx";
import { MarketIcon } from "@/components/market.icon.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { SAY } from "@/lib/market.hire.words.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { installedStatuses, MARKET_API, MARKET_PATH } from "@/lib/market.view.ts";
import { agentHref } from "@/lib/roles.view.ts";

interface Props { items: InstalledView[]; markets: MarketView[]; etag: string; write: boolean; onNotice: (n: Notice) => void; onReload: () => void }
type RowProps = Omit<Props, "items" | "markets"> & { item: InstalledView; checkedAt: string | null };
const STATUS_ICON = { revoked: Ban, disabled: CircleSlash, update: Download, edited: Pencil, current: Check } as const;

/** The menu of one hired agent: navigation always, Update and Fire only when writes are allowed. */
export function installedMenu(i: InstalledView, write: boolean, act: { update: () => void; fire: () => void }): RowMenuItem[] {
  const go = (href: string) => () => { location.hash = href; };
  const items: RowMenuItem[] = [];
  const open = agentHref(i.name);
  if (open) items.push({ id: "open", label: SAY().openAgent, onSelect: go(open) });
  if (i.market) items.push({ id: "view", label: SAY().viewInMarket, onSelect: go(hashHref(MARKET_PATH, { market: i.market.name, agent: i.id })) });
  if (write && i.market && i.update) items.push({ id: "update", label: SAY().updateTo(i.latest!), onSelect: act.update });
  if (write) items.push({ id: "fire", label: SAY().fire, onSelect: act.fire, destructive: true });
  return items;
}

function Row({ item: i, checkedAt, etag, write, onNotice, onReload }: RowProps) {
  const c = useMarketChange({ installed: { name: i.name, update: i.update }, edited: i.edited, etag, onNotice, onReload });
  return (
    <li className={`flex flex-col gap-3 p-4 ${i.revoked ? "bg-tone-danger-bg/40" : ""}`}>
      <div className="flex items-center gap-3">
        <MarketIcon id={i.id} size={40} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate font-semibold">{i.name}</span>
            {installedStatuses(i).map((s) => <ToneBadge key={s.id} tone={s.tone} icon={STATUS_ICON[s.id]}>{s.id === "update" ? SAY().updateTo(i.latest!) : s.label}</ToneBadge>)}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {i.id} · v{i.version}{` · ${i.market?.name ?? SAY().marketRemoved}`} · {SAY().checkedAt} <RelativeTime iso={checkedAt} />
          </p>
        </div>
        {write && i.market && i.update && !i.revoked && (
          <Button size="sm" variant="outline" busy={c.act} disabled={c.busy} className="max-sm:hidden" onClick={c.openUpdate}><ArrowUpCircle aria-hidden />{c.busy ? SAY().checking : SAY().update}</Button>
        )}
        <ClaudeRowMenu name={i.name} items={installedMenu(i, write, { update: c.openUpdate, fire: c.openFire })} />
      </div>
      {i.revoked && <RevokedBanner reason={i.revoked.reason} at={i.revoked.at} what={i.name} />}
      {c.dialog}
    </li>
  );
}

/** Agents hired from a market: status (up to date, update, edited, revoked, disabled), last check and an actions menu. */
export function InstalledTab({ items, markets, etag, write, onNotice, onReload }: Props) {
  const [checking, setChecking] = useState(false);
  async function check() {
    setChecking(true);
    try {
      await sendJson("POST", `${MARKET_API}/refresh`, {}, etag);
      onNotice({ tone: "success", text: SAY().checkedAll });
    } catch (err) {
      onNotice({ tone: "danger", text: toFailure(err).text });
    } finally {
      setChecking(false);
      onReload();
    }
  }
  if (items.length === 0) {
    return (
      <EmptyState icon={PackageOpen} title={SAY().nothingHired} line={SAY().nothingHiredLine} action={{ label: SAY().browse, href: hashHref(MARKET_PATH) }} />
    );
  }
  const updates = items.filter((i) => i.update).length, revoked = items.filter((i) => i.revoked).length;
  const fetchedAt = (url: string | undefined) => markets.find((m) => m.url === url)?.fetchedAt ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{SAY().fromMarkets(items.length)}{updates > 0 && ` · ${SAY().updates(updates)}`}{revoked > 0 && ` · ${SAY().revokedCount(revoked)}`}</p>
        {write && <Button variant="outline" busy={checking && "look"} onClick={() => void check()}><RefreshCw aria-hidden />{checking ? SAY().checking : SAY().checkUpdates}</Button>}
      </div>
      <ul aria-label={SAY().hiredList} className="flex flex-col gap-1 overflow-hidden rounded-xl bg-card">
        {items.map((i) => <Row key={i.name} item={i} checkedAt={fetchedAt(i.market?.url)} etag={etag} write={write} onNotice={onNotice} onReload={onReload} />)}
      </ul>
    </div>
  );
}
