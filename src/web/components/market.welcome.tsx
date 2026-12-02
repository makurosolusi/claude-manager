import { useState } from "react";
import { Laptop, Search, ShieldCheck, Store, UserPlus } from "lucide-react";
import type { LocalMarketResponse } from "../../server/market.types.ts";
import { AddMarketDialog } from "@/components/market.add.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { agentCountText } from "@/lib/market.view.ts";

const STEPS = [
  { icon: Store, title: "Add a market", text: "Paste its address and confirm the signing key it shows." },
  { icon: Search, title: "Browse", text: "Search agents, compare ratings and see every tool they ask for." },
  { icon: UserPlus, title: "Preview and hire", text: "Review what is copied, then add it to your team and divisions." },
];

interface Props { local: LocalMarketResponse | null; write: boolean; etag: string; onNotice: (n: Notice) => void; onReload: () => void }

/** First run, no market yet: what a market is, why it is safe, Add a market, and one-click connect to a market on this machine. */
export function MarketWelcome({ local, write, etag, onNotice, onReload }: Props) {
  const [dialog, setDialog] = useState<"add" | "local" | null>(null);
  const found = local?.candidate && !local.added ? local.candidate : null;
  const host = local ? new URL(local.url).host : "";
  return (
    <>
      <section aria-labelledby="market-welcome" className="flex flex-col items-center gap-6 rounded-2xl border bg-card px-5 py-10 text-center sm:px-10">
        <span className="flex size-16 items-center justify-center rounded-2xl border bg-muted/40"><Store aria-hidden className="size-8" /></span>
        <div className="flex max-w-xl flex-col gap-2">
          <h2 id="market-welcome" className="text-2xl font-semibold tracking-[-0.01em]">Hire ready-made agents</h2>
          <p className="text-muted-foreground">A market is a catalogue of agents other people publish: reviewers, testers, security auditors and more. Add one to browse its agents and hire them into your team.</p>
          <p className="inline-flex items-center justify-center gap-1.5 text-sm"><ShieldCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />Every agent is signature-checked, and you preview its tools before you hire it.</p>
        </div>
        {write ? (
          <div className="flex w-full max-w-md flex-col gap-3">
            {found && (
              <div className="flex flex-col gap-3 rounded-xl border border-tone-info-border bg-tone-info-bg p-4 text-left text-tone-info-fg">
                <p className="flex items-center gap-2 font-medium"><Laptop aria-hidden className="size-4" />Found a market on this machine</p>
                <p className="text-sm">{found.name} at {host}{agentCountText(found.agents, found.agentsMore) && ` · ${agentCountText(found.agents, found.agentsMore)}`}</p>
                <Button onClick={() => setDialog("local")}>Connect to local market ({host})</Button>
              </div>
            )}
            <Button size="lg" variant={found ? "outline" : "default"} onClick={() => setDialog("add")}>Add a market</Button>
          </div>
        ) : <p className="text-sm text-muted-foreground">Read-only: add a market with <code className="font-mono">claude-manager market add &lt;url&gt;</code>.</p>}
        <ol className="grid w-full max-w-3xl gap-3 text-left sm:grid-cols-3">
          {STEPS.map((s, n) => (
            <li key={s.title} className="flex gap-3 rounded-xl border p-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold" aria-hidden>{n + 1}</span>
              <span><span className="flex items-center gap-1.5 text-sm font-medium"><s.icon aria-hidden className="size-4" />{s.title}</span><span className="text-xs text-muted-foreground">{s.text}</span></span>
            </li>
          ))}
        </ol>
      </section>
      {write && <AddMarketDialog open={dialog !== null} candidate={dialog === "local" ? found : null} etag={etag} onClose={() => setDialog(null)} onNotice={onNotice} onReload={onReload} />}
    </>
  );
}
