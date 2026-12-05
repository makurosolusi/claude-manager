import { useState } from "react";
import { Laptop, ShieldCheck } from "lucide-react";
import type { LocalMarketResponse } from "../../server/market.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AddMarketDialog } from "@/components/market.add.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { Notice } from "@/lib/agent.write.ts";
import { agentCountText } from "@/lib/market.view.ts";

/** The three steps, as one short line each. */
export const WELCOME_STEPS = ["Add a market and confirm its signing key", "Browse agents and the tools they ask for", "Preview, then hire into a team"] as const;

/** Sample hires that show what a market holds (faces only: nothing is fetched). */
const SAMPLES = [
  { face: "reviewer", title: "Code reviewer", line: "Finds the bug before it ships" },
  { face: "tester", title: "Test writer", line: "Pins every fix with a test" },
  { face: "writer", title: "Docs helper", line: "Keeps the README true" },
] as const;

interface Props { local: LocalMarketResponse | null; write: boolean; etag: string; onNotice: (n: Notice) => void; onReload: () => void }

/** First run, no market yet: what a market is, why it is safe, Add a market, and one-click connect to a market on this machine. */
export function MarketWelcome({ local, write, etag, onNotice, onReload }: Props) {
  const [dialog, setDialog] = useState<"add" | "local" | null>(null);
  const found = local?.candidate && !local.added ? local.candidate : null;
  const host = local ? new URL(local.url).host : "";
  return (
    <>
      <section aria-labelledby="market-welcome" className="flex flex-col items-center gap-6 rounded-2xl border bg-card px-5 py-10 text-center sm:px-10">
        <ul aria-label="Agents you could hire" className="flex flex-wrap justify-center gap-3">
          {SAMPLES.map((b, i) => (
            <li key={b.face} className={cn("flex w-36 flex-col items-center gap-1.5 rounded-xl border bg-background p-3 shadow-xs motion-safe:transition-transform motion-safe:hover:-translate-y-0.5", i === 1 && "sm:-translate-y-2")}>
              <AgentAvatar role={b.face} size={56} decorative />
              <span className="text-sm font-medium">{b.title}</span>
              <span className="text-xs text-muted-foreground">{b.line}</span>
            </li>
          ))}
        </ul>
        <div className="flex max-w-xl flex-col gap-2">
          <h2 id="market-welcome" className="text-2xl font-semibold tracking-[-0.01em]">Hire ready-made agents</h2>
          <p className="text-muted-foreground">A market is a catalogue of agents other people publish. Add one, then hire its reviewers, testers and auditors into your teams.</p>
          <p className="inline-flex items-center justify-center gap-1.5 text-sm"><ShieldCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />Every agent is signature-checked, and you preview its tools before you hire it.</p>
        </div>
        {write ? (
          <div className="flex w-full max-w-md flex-col items-center gap-2">
            {found ? (
              <>
                <Button size="lg" className="w-full" onClick={() => setDialog("local")}><Laptop aria-hidden />Connect to local market ({host})</Button>
                <p className="text-xs text-muted-foreground">{found.name} found on this machine{agentCountText(found.agents, found.agentsMore) && ` · ${agentCountText(found.agents, found.agentsMore)}`}. <Button variant="link" className="h-auto p-0 text-xs" onClick={() => setDialog("add")}>Add another market</Button></p>
              </>
            ) : <Button size="lg" className="w-full" onClick={() => setDialog("add")}>Add a market</Button>}
          </div>
        ) : <p className="text-sm text-muted-foreground">Read-only: add a market with <code className="font-mono">claude-manager market add &lt;url&gt;</code>.</p>}
        <ol aria-label="How it works" className="flex flex-col gap-1 text-left text-sm text-muted-foreground sm:flex-row sm:gap-5">
          {WELCOME_STEPS.map((t, n) => (
            <li key={t} className="flex items-center gap-2">
              <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">{n + 1}</span>{t}
            </li>
          ))}
        </ol>
      </section>
      {write && <AddMarketDialog open={dialog !== null} candidate={dialog === "local" ? found : null} etag={etag} onClose={() => setDialog(null)} onNotice={onNotice} onReload={onReload} />}
    </>
  );
}
