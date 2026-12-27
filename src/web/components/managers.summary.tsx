import { Bot, CircleCheck, Radio, Users, Wallet } from "lucide-react";
import { useContext } from "react";
import { FaceStack, type StackBot } from "@/components/face.stack.tsx";
import { StatStrip, type StatItem } from "@/components/kpi.card.tsx";
import { SUMMARY_SAY } from "@/components/managers.page.words.ts";
import { Button } from "@/components/ui/button.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { HomeSeen } from "@/lib/home.workers.ts";
import { LIST_POLL_MS } from "@/lib/managers.live.ts";
import { BUDGET_ROUTE, isPaused, LEVEL_TONE, levelFor, overrideLabel, spentText, usedPct, type BudgetCtl } from "@/lib/budget.model.ts";
import type { AttentionItem } from "@/lib/managers.attention.ts";

/** `away`: nothing answers at all, which the shell says. */
export type HostState = "running" | "reconnecting" | "stopped" | "away";
const LINK = "inline-flex min-h-11 items-center rounded-sm underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0";

function BudgetCell({ budget: b, canWrite }: { budget: BudgetCtl; canWrite: boolean }) {
  const level = levelFor(b.state);
  const t = SUMMARY_SAY();
  return (
    <div role="group" aria-label={t.budget} data-level={level} className="flex flex-col gap-1.5 text-sm whitespace-normal">
      <span className="py-1 font-medium tabular-nums">{t.today(spentText(b.state))}</span>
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
  /** Helpers the manager rows count, for when none of them is known by face yet. */
  helpers?: number;
}

/** "Live · refreshes every 10 s" while the host answers; "Live updates paused" otherwise. While away it only keeps its place, so nothing moves. */
function LiveNote({ host }: { host: HostState }) {
  const live = host === "running" || host === "away";
  return (
    <span className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", host === "away" && "invisible")}>
      <Radio aria-hidden className={cn("size-3.5 flex-none", live ? cn(TONE_CLASSES.success.text, "motion-safe:animate-pulse") : TONE_CLASSES.neutral.text)} />
      {live ? SUMMARY_SAY().live(LIST_POLL_MS / 1000) : SUMMARY_SAY().paused}
    </span>
  );
}

/** One strip: managers running now, today's budget, the bots working right now and what needs the owner (each item links to it). "None" is said only once it was read on this visit. */
export function SummaryStrip({ host, budget, attention, canWrite, running, costUsd, costFailed, working = [], helpers = 0 }: Props) {
  const t = SUMMARY_SAY();
  const { stale, helpersOpen } = useContext(HomeSeen);
  const items: StatItem[] = [
    ...(running === undefined ? [] : [{ label: t.running, icon: Bot, value: running, extra: <LiveNote host={host} /> }]),
    {
      label: budget ? t.budget : t.costToday, icon: Wallet,
      extra: budget ? <BudgetCell budget={budget} canWrite={canWrite} /> : (
        <span className="flex flex-col gap-1">
          <span className={cn("py-1 text-sm tabular-nums", costUsd === undefined ? "text-muted-foreground" : "font-medium")}>{costUsd !== undefined ? t.est(fmtUsd(costUsd)) : costFailed ? "—" : t.loading}</span>
          {costUsd === undefined && costFailed && <span className="text-xs text-muted-foreground">{t.costFailed}</span>}
          <a href={hashHref(BUDGET_ROUTE)} className={cn(LINK, "text-xs underline")}>{t.budgetSettings}</a>
        </span>
      ),
    },
    {
      label: t.working, icon: Users,
      extra: working.length
        ? <span className="flex items-center gap-2"><FaceStack bots={working} label={t.working} size={28} max={5} /><span className="text-sm font-medium tabular-nums">{working.length}</span></span>
        : <span className="py-1 text-sm text-muted-foreground">{stale || helpersOpen || helpers > 0 ? notChecked() : t.noBots}</span>,
    },
    {
      label: t.attention, icon: NEEDS_ICON,
      extra: attention.length === 0 && stale
        ? <span className="flex min-h-7 items-center text-sm text-muted-foreground">{notChecked()}</span>
        : attention.length === 0
        ? <span className="flex min-h-7 items-center gap-1.5 text-sm"><CircleCheck aria-hidden className={cn("size-4", TONE_CLASSES.success.text)} />{t.nothing}</span>
        : (
          <ul className="flex min-h-7 flex-wrap items-center gap-x-1.5 text-sm whitespace-normal max-sm:-my-2">
            {attention.map((i, n) => (
              <li key={i.key} className="flex items-center gap-1.5">
                {n > 0 && <span aria-hidden className="text-muted-foreground">·</span>}
                <a href={i.href} className={cn(LINK, "font-medium", TONE_CLASSES.warning.text)}>{i.text}</a>
              </li>
            ))}
          </ul>
        ),
    },
  ];
  return <StatStrip label={t.summary} items={items} />;
}
