import { Store } from "lucide-react";
import type { PluginsView } from "../../server/claude.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { PLUGIN_SAY } from "@/lib/claude.extras.words.ts";

/** Known marketplaces, each with "Update marketplace" (runs `claude plugin marketplace update`). Hook-free. */
export function MarketplaceList({ marketplaces, readOnly, locked, pending, onUpdate }: {
  marketplaces: PluginsView["marketplaces"]; readOnly: boolean; locked: boolean; pending: string | null; onUpdate: (name: string) => void;
}) {
  if (!marketplaces.length) return null;
  const t = PLUGIN_SAY();
  return (
    <section className="flex flex-col gap-2" aria-label={t.marketplaces}>
      <h3 className="flex items-center gap-1.5 text-sm font-medium"><Store aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.marketplaces}</h3>
      <ul className="flex flex-col gap-1 rounded-md bg-foreground/[0.04]">
        {marketplaces.map((m) => (
          <li key={m.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="font-mono text-xs break-all">{m.name}</span>
            {!readOnly && (
              <Button size="xs" variant="outline" disabled={locked} busy={pending === `marketplace:${m.name}` && "tool"} onClick={() => onUpdate(m.name)} className={TAP}>
                {pending === `marketplace:${m.name}` ? t.updating : t.updateMarketplace}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Available = PluginsView["available"][number];

/** One installable plugin: name, version, description, and (for writers) a scope select with Install. */
function AvailableRow({ a, readOnly, locked, pending, onInstall }: { a: Available; readOnly: boolean; locked: boolean; pending: string | null; onInstall: (id: string, scope: string) => void }) {
  const t = PLUGIN_SAY();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <div className="min-w-0"><div className="font-mono text-xs break-all">{a.id}{a.version && <span className="ml-1.5 text-fg-subtle">{a.version}</span>}</div>{a.description && <p className="text-xs text-muted-foreground">{a.description}</p>}</div>
      {!readOnly && (
        <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); onInstall(a.id, String(new FormData(e.currentTarget).get("scope"))); }}>
          <Select name="scope" label={t.scopeFor(a.id)} defaultValue="user"><option value="user">{t.user}</option><option value="project">{t.project}</option><option value="local">{t.local}</option></Select>
          <Button type="submit" size="xs" disabled={locked} busy={pending === `install:${a.id}` && "tool"} className={TAP}>{pending === `install:${a.id}` ? t.installing : t.install}</Button>
        </form>
      )}
    </li>
  );
}

/** Collapsed "Browse marketplaces": plugins to install, grouped by marketplace, then the marketplaces with their update buttons. */
export function BrowseMarketplaces({ available, marketplaces, readOnly, locked, pending, onInstall, onUpdate }: {
  available: Available[]; marketplaces: PluginsView["marketplaces"]; readOnly: boolean; locked: boolean; pending: string | null;
  onInstall: (id: string, scope: string) => void; onUpdate: (name: string) => void;
}) {
  const groups = [...Map.groupBy(available, (a) => a.marketplace)];
  const t = PLUGIN_SAY();
  return (
    <details className="rounded-md bg-foreground/[0.04] p-3">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-0">{t.browse}</summary>
      <div className="mt-3 flex flex-col gap-4">
        {!available.length && <p className="text-sm text-muted-foreground">{t.noneAvailable}</p>}
        {groups.map(([market, items]) => (
          <section key={market} className="flex flex-col gap-1" aria-label={t.pluginsFrom(market)}>
            <h4 className="text-xs font-medium text-muted-foreground">{market}</h4>
            <ul className="flex flex-col gap-1 rounded-md bg-foreground/[0.04]">{items.map((a) => <AvailableRow key={a.id} a={a} readOnly={readOnly} locked={locked} pending={pending} onInstall={onInstall} />)}</ul>
          </section>
        ))}
        <MarketplaceList marketplaces={marketplaces} readOnly={readOnly} locked={locked} pending={pending} onUpdate={onUpdate} />
      </div>
    </details>
  );
}
