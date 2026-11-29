import { CircleCheck, type LucideIcon, Server, ServerOff, WifiOff, Wallet } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { BUDGET_ROUTE, isPaused, LEVEL_TONE, levelFor, OVERRIDE_LABEL, usedPct, type BudgetCtl } from "@/lib/budget.model.ts";
import type { AttentionItem } from "@/lib/managers.attention.ts";

export type HostState = "running" | "reconnecting" | "stopped";
const HOST: Record<HostState, { label: string; tone: ToneKey; icon: LucideIcon }> = {
  running: { label: "Running", tone: "success", icon: Server },
  reconnecting: { label: "Reconnecting", tone: "warning", icon: WifiOff },
  stopped: { label: "Stopped", tone: "danger", icon: ServerOff },
};
const LINK = "inline-flex min-h-11 items-center rounded-sm underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0";

const Cell = ({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: React.ReactNode }) => (
  <div className="flex min-w-0 flex-col gap-1.5 p-3">
    <h2 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon aria-hidden className="size-3.5" />{title}</h2>
    {children}
  </div>
);

function BudgetCell({ budget: b, canWrite }: { budget: BudgetCtl; canWrite: boolean }) {
  const level = levelFor(b.state);
  return (
    <div role="group" aria-label="Budget" data-level={level} className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium tabular-nums">Today est. {fmtUsd(b.state.spentTodayUsd)} of {fmtUsd(b.state.limitTodayUsd)}</span>
      <span role="meter" aria-label="Budget used today" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct(b.state)} className="h-1.5 w-full max-w-48 overflow-hidden rounded-full bg-muted">
        <span className={cn("block h-full rounded-full", TONE_CLASSES[LEVEL_TONE[level]].dot)} style={{ width: `${usedPct(b.state)}%` }} />
      </span>
      <span className="flex flex-wrap items-center gap-x-3">
        <a href={hashHref(BUDGET_ROUTE)} className={cn(LINK, "text-xs text-muted-foreground hover:text-foreground")}>Budget settings</a>
        {isPaused(level) && canWrite && <Button size="sm" variant="outline" disabled={b.busy} onClick={b.onOverride} className="max-sm:min-h-11">{OVERRIDE_LABEL}</Button>}
      </span>
      {b.error && <span role="alert" className="text-xs text-tone-danger-fg">{b.error}</span>}
    </div>
  );
}

interface Props { host: HostState; budget?: BudgetCtl; attention: readonly AttentionItem[]; canWrite: boolean }

/** One card, three cells: host state, today's budget and what needs the owner (each item links to it). */
export function SummaryStrip({ host, budget, attention, canWrite }: Props) {
  const h = HOST[host];
  return (
    <section aria-label="Summary" className="grid divide-y rounded-lg border bg-card text-card-foreground md:grid-cols-3 md:divide-x md:divide-y-0">
      <Cell title="Host" icon={Server}><span><ToneBadge tone={h.tone} icon={h.icon}>{h.label}</ToneBadge></span></Cell>
      <Cell title="Budget" icon={Wallet}>
        {budget ? <BudgetCell budget={budget} canWrite={canWrite} /> : <a href={hashHref(BUDGET_ROUTE)} className={cn(LINK, "text-sm underline")}>Budget settings</a>}
      </Cell>
      <Cell title="Needs attention" icon={CircleCheck}>
        {attention.length === 0
          ? <span className="flex items-center gap-1.5 text-sm"><CircleCheck aria-hidden className={cn("size-4", TONE_CLASSES.success.text)} />Nothing needs you</span>
          : <ul className="flex flex-wrap items-center gap-x-1.5 text-sm">
              {attention.map((i, n) => (
                <li key={i.key} className="flex items-center gap-1.5">
                  {n > 0 && <span aria-hidden className="text-muted-foreground">·</span>}
                  <a href={i.href} className={cn(LINK, "font-medium", TONE_CLASSES.warning.text)}>{i.text}</a>
                </li>
              ))}
            </ul>}
      </Cell>
    </section>
  );
}
