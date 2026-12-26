import { useState } from "react";
import { Laptop, ShieldCheck } from "lucide-react";
import type { LocalMarketResponse } from "../../server/market.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AddMarketDialog } from "@/components/market.add.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { Notice } from "@/lib/agent.write.ts";
import { agentCountText } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.hire.words.ts";

/** Sample hires that show what a market holds (faces only: nothing is fetched). */
const SAMPLES = ["reviewer", "tester", "writer"] as const;

interface Props { local: LocalMarketResponse | null; write: boolean; etag: string; onNotice: (n: Notice) => void; onReload: () => void }

/** First run, no market yet: what a market is, why it is safe, Add a market, and one-click connect to a market on this machine. */
export function MarketWelcome({ local, write, etag, onNotice, onReload }: Props) {
  const [dialog, setDialog] = useState<"add" | "local" | null>(null);
  const found = local?.candidate && !local.added ? local.candidate : null;
  const host = local ? new URL(local.url).host : "";
  const t = SAY();
  return (
    <>
      <section aria-labelledby="market-welcome" className="flex flex-col items-center gap-4 rounded-2xl border bg-card px-3 py-5 text-center sm:gap-6 sm:px-10 sm:py-10">
        <ul aria-label={t.samplesAria} className="flex flex-wrap justify-center gap-2 sm:gap-3">
          {SAMPLES.map((face, i) => (
            <li key={face} className={cn("flex w-24 flex-col items-center gap-1.5 rounded-xl border bg-background p-2 shadow-xs motion-safe:transition-transform motion-safe:hover:-translate-y-0.5 sm:w-36 sm:p-3", i === 1 && "sm:-translate-y-2")}>
              <AgentAvatar role={face} size={56} decorative />
              <span className="text-sm font-medium">{t.samples[face].title}</span>
              <span className="text-xs text-muted-foreground max-sm:sr-only">{t.samples[face].line}</span>
            </li>
          ))}
        </ul>
        <div className="flex max-w-xl flex-col gap-2">
          <h2 id="market-welcome" className="text-2xl font-semibold tracking-[-0.01em]">{t.welcomeTitle}</h2>
          <p className="text-muted-foreground">{t.welcomeLead}</p>
          <p className="inline-flex items-center justify-center gap-1.5 text-sm"><ShieldCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />{t.welcomeSafe}</p>
        </div>
        {write ? (
          <div className="flex w-full max-w-md flex-col items-center gap-2">
            {found ? (
              <>
                <Button size="lg" className="max-sm:w-full" onClick={() => setDialog("local")}><Laptop aria-hidden />{t.connectLocal(host)}</Button>
                <p className="text-xs text-muted-foreground">{t.found(found.name)}{agentCountText(found.agents, found.agentsMore) && ` · ${agentCountText(found.agents, found.agentsMore)}`}. <Button variant="link" className="h-auto p-0 text-xs" onClick={() => setDialog("add")}>{t.addAnother}</Button></p>
              </>
            ) : <Button size="lg" className="max-sm:w-full" onClick={() => setDialog("add")}>{t.addMarket}</Button>}
          </div>
        ) : <p className="text-sm text-muted-foreground">{t.readOnlyAdd} <code className="font-mono">claude-manager market add &lt;url&gt;</code>.</p>}
        <ol aria-label={t.how} className="flex flex-col gap-1 text-left text-sm text-muted-foreground sm:flex-row sm:gap-5">
          {t.steps.map((step, n) => (
            <li key={step} className="flex items-center gap-2">
              <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">{n + 1}</span>{step}
            </li>
          ))}
        </ol>
      </section>
      {write && <AddMarketDialog open={dialog !== null} candidate={dialog === "local" ? found : null} etag={etag} onClose={() => setDialog(null)} onNotice={onNotice} onReload={onReload} />}
    </>
  );
}
