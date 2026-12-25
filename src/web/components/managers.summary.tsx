import { Bot, CircleCheck, type LucideIcon, Users, Wallet } from "lucide-react";
import { FaceStack, type StackBot } from "@/components/face.stack.tsx";
import { SUMMARY_SAY } from "@/components/managers.page.words.ts";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { LIST_POLL_MS } from "@/lib/managers.live.ts";
import { BUDGET_ROUTE, isPaused, LEVEL_TONE, levelFor, overrideLabel, spentText, usedPct, type BudgetCtl } from "@/lib/budget.model.ts";
import type { AttentionItem } from "@/lib/managers.attention.ts";

export type HostState = "running" | "reconnecting" | "stopped";
const LINK = "inline-flex min-h-11 items-center rounded-sm underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0";

const Cell = ({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: React.ReactNode }) => (
  <div className="flex min-w-0 flex-col gap-1.5 bg-card p-3">
    <h2 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon aria-hidden className="size-3.5" />{title}</h2>
    {children}
  </div>
);

function BudgetCell({ budget: b, canWrite }: { budget: BudgetCtl; canWrite: boolean }) {
  const level = levelFor(b.state);
  const t = SUMMARY_SAY();
  return (
    <div role="group" aria-label={t.budget} data-level={level} className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium tabular-nums">{t.today(spentText(b.state))}</span>
      <span role="meter" aria-label={t.budgetUsed} aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct(b.state)} className="h-1.5 w-full max-w-48 overflow-hidden rounded-full bg-muted">
        <span className={cn("block h-full rounded-full", TONE_CLASSES[LEVEL_TONE[level]].dot)} style={{ width: `${usedPct(b.state)}%` }} />
      </span>
      <span className="flex flex-wrap items-center gap-x-3">
        <a href={hashHref(BUDGET_ROUTE)} className={cn(LINK, "text-xs text-muted-foreground hover:text-foreground")}>{t.budgetSettings}</a>
        {isPaused(level) && canWrite && <Button size="sm" variant="outline" disabled={b.busy} onClick={b.onOverride} className="max-sm:min-h-11">{overrideLabel()}</Button>}
      </span>
      {b.error && <span role="alert" className="text-xs text-tone-danger-fg">{b.error}</span>}
    </div>
  );
}

interface Props {
  host: HostState;
  budget?: BudgetCtl;
  attention: readonly AttentionItem[];
  canWrite: boolean;
  /** Managers running now (host and terminal); the cell is left out when undefined. */
  running?: number;
  /** What all chats cost today, shown when there is no budget bar; undefined = not known yet. */
  costUsd?: number;
  /** The last read of the cost failed: "—" and why instead of "Loading…". */
  costFailed?: boolean;
  /** Workers running now across every manager (faces in the "Working now" cell); the host's own state lives in the sidebar. */
  working?: readonly StackBot[];
}

/** "Live · refreshes every 10 s" while the host answers; "Live updates paused" otherwise. */
function LiveNote({ host }: { host: HostState }) {
  const live = host === "running";
  return (
    <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 flex-none rounded-full", live ? cn(TONE_CLASSES.success.dot, "motion-safe:animate-pulse") : TONE_CLASSES.neutral.dot)} />
      {live ? SUMMARY_SAY().live(LIST_POLL_MS / 1000) : SUMMARY_SAY().paused}
    </span>
  );
}

/** One card: managers running now, the bots working right now, today's budget and what needs the owner (each item links to it). */
export function SummaryStrip({ host, budget, attention, canWrite, running, costUsd, costFailed, working = [] }: Props) {
  const t = SUMMARY_SAY();
  return (
    <section aria-label={t.summary} className={cn("grid gap-px overflow-hidden rounded-lg border bg-border text-card-foreground", running === undefined ? "md:grid-cols-3" : "grid-cols-2 lg:grid-cols-4")}>
      {running !== undefined && (
        <Cell title={t.running} icon={Bot}>
          <span className="text-2xl leading-none font-semibold tabular-nums">{running}</span>
          <LiveNote host={host} />
        </Cell>
      )}
      <Cell title={budget ? t.budget : t.costToday} icon={Wallet}>
        {budget ? <BudgetCell budget={budget} canWrite={canWrite} /> : (
          <span className="flex flex-col gap-1">
            <span className={cn("text-sm tabular-nums", costUsd === undefined ? "text-muted-foreground" : "font-medium")}>{costUsd !== undefined ? t.est(fmtUsd(costUsd)) : costFailed ? "—" : t.loading}</span>
            {costUsd === undefined && costFailed && <span className="text-xs text-muted-foreground">{t.costFailed}</span>}
            <a href={hashHref(BUDGET_ROUTE)} className={cn(LINK, "text-xs underline")}>{t.budgetSettings}</a>
          </span>
        )}
      </Cell>
      <Cell title={t.working} icon={Users}>
        {working.length
          ? <span className="flex items-center gap-2"><FaceStack bots={working} label={t.working} size={28} max={5} /><span className="text-sm font-medium tabular-nums">{working.length}</span></span>
          : <span className="text-sm text-muted-foreground">{t.noBots}</span>}
      </Cell>
      <Cell title={t.attention} icon={CircleCheck}>
        {attention.length === 0
          ? <span className="flex items-center gap-1.5 text-sm"><CircleCheck aria-hidden className={cn("size-4", TONE_CLASSES.success.text)} />{t.nothing}</span>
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
