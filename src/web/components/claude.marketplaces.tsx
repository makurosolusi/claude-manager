import type { PluginsView } from "../../server/claude.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";

export const UPDATE_MARKETPLACE = "Update marketplace";

/** Known marketplaces, each with "Update marketplace" (runs `claude plugin marketplace update`). Hook-free. */
export function MarketplaceList({ marketplaces, readOnly, locked, pending, onUpdate }: {
  marketplaces: PluginsView["marketplaces"]; readOnly: boolean; locked: boolean; pending: string | null; onUpdate: (name: string) => void;
}) {
  if (!marketplaces.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Marketplaces">
      <h3 className="text-sm font-medium">Marketplaces</h3>
      <ul className="divide-y rounded-md border">
        {marketplaces.map((m) => (
          <li key={m.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="font-mono text-xs break-all">{m.name}</span>
            {!readOnly && (
              <Button size="xs" variant="outline" disabled={locked} onClick={() => onUpdate(m.name)} className={TAP}>
                {pending === `marketplace:${m.name}` ? "Updating…" : UPDATE_MARKETPLACE}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
