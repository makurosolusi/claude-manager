import { useState } from "react";
import { Bot, Clock, KeyRound, RefreshCw, Store, Trash2 } from "lucide-react";
import type { MarketView } from "../../server/market.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { AddMarketButton } from "@/components/market.add.dialog.tsx";
import { MarketTokenField } from "@/components/market.token.field.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { SAY } from "@/lib/market.hire.words.ts";
import { MARKET_API } from "@/lib/market.view.ts";

interface Props { markets: MarketView[]; etag: string; write: boolean; onNotice: (n: Notice) => void; onReload: () => void }

/** Trusted markets with their pinned key fingerprint, last refresh and size; Refresh and Remove (confirmed). */
export function MarketsTab({ markets, etag, write, onNotice, onReload }: Props) {
  const [removing, setRemoving] = useState<MarketView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function run(name: string, work: () => Promise<unknown>, done: string) {
    setBusy(name);
    try {
      await work();
      onNotice({ tone: "success", text: done });
    } catch (err) {
      onNotice({ tone: "danger", text: toFailure(err).text });
    } finally {
      setBusy(null);
      setRemoving(null);
      onReload();
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{markets.length ? SAY().trusted(markets.length) : SAY().noMarket}{!write && !markets.length && <> {SAY().addWith} <code className="font-mono">claude-manager market add &lt;url&gt;</code>.</>}</p>
        {write && <AddMarketButton etag={etag} onNotice={onNotice} onReload={onReload} />}
      </div>
      <ul className="grid gap-3 lg:grid-cols-2">
        {markets.map((m) => (
          <li key={m.url} className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted/40"><Store aria-hidden className="size-5" /></span>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-semibold">{m.name}</h2>
                <p className="break-all text-xs text-muted-foreground">{m.url}</p>
              </div>
            </div>
            <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-xs">
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Bot aria-hidden className="size-3.5" />{SAY().agents}</dt><dd>{m.agents}</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Clock aria-hidden className="size-3.5" />{SAY().lastRefresh}</dt><dd>{m.fetchedAt ? <RelativeTime iso={m.fetchedAt} /> : SAY().never}</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground"><KeyRound aria-hidden className="size-3.5" />{SAY().key}</dt><dd className="font-mono">{m.keyId}</dd>
            </dl>
            <div>
              <p className="mb-1 text-xs text-muted-foreground">{SAY().fingerprintShort}</p>
              <code className="block rounded-md border bg-muted/30 p-2 font-mono text-xs break-all">{m.fingerprint}</code>
            </div>
            <MarketTokenField market={m} write={write} onNotice={onNotice} onReload={onReload} />
            {write && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy !== null} onClick={() => void run(m.name, () => sendJson("POST", `${MARKET_API}/refresh`, { market: m.name }, etag), SAY().refreshed(m.name))}>
                  <RefreshCw aria-hidden className={busy === m.name ? "animate-spin" : ""} />{busy === m.name ? SAY().refreshing : SAY().refresh}
                </Button>
                <Button size="sm" variant="ghost" className="text-tone-danger-fg max-sm:min-h-11" disabled={busy !== null} onClick={() => setRemoving(m)}><Trash2 aria-hidden />{SAY().remove}</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {write && <ConfirmDialog
        open={!!removing} busy={busy !== null} destructive title={SAY().removeTitle(removing?.name ?? null)} confirmLabel={SAY().removeMarket} onCancel={() => setRemoving(null)}
        onConfirm={() => void run(removing!.name, () => sendJson("DELETE", `${MARKET_API}/markets/${encodeURIComponent(removing!.name)}`, undefined, etag), SAY().removed(removing!.name))}
        body={<p>{SAY().removeLine}</p>}
      />}
    </div>
  );
}
