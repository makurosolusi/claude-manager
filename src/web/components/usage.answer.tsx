// Usage and Budget's answer on screen: the verdict under the title, the bar of today's limit, and "Worth doing".
import { Coins, PowerOff, Sparkles, TrendingUp, type LucideIcon } from "lucide-react";
import { AdviceRow } from "@/components/advice.row.tsx";
import { TAP } from "@/components/card.actions.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { BUDGET_ROUTE, overrideLabel, spentText, usedPct, type BudgetCtl } from "@/lib/budget.model.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { todayVerdict, usageSay, type Suggestion } from "@/lib/usage.verdict.ts";
import type { BudgetView } from "@/lib/smart.client.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { retry: "Retry", worth: "Worth doing", more: (name: string) => `More for ${name}`, bar: (text: string) => `Spent today: ${text}`, limits: "Change the limit" },
  { retry: "Coba lagi", worth: "Layak dikerjakan", more: (name) => `Lainnya untuk ${name}`, bar: (text) => `Terpakai hari ini: ${text}`, limits: "Ubah batas" },
);

export interface UsageVerdictProps {
  view: BudgetView | undefined;
  error?: Error;
  onRetry: () => void;
  /** Present while the limits are on. */
  ctl: BudgetCtl | undefined;
  readOnly: boolean;
  /** What causes the period's spend; empty when unknown. */
  cause?: string;
  /** What the header says while the budget is still being read. */
  loading: string;
}

/** The header's line: today's verdict and the cause, with "+$5 today" when that ends the pause. */
export function UsageVerdict({ view, error, onRetry, ctl, readOnly, cause = "", loading }: UsageVerdictProps) {
  if (!view) {
    if (!error) return loading;
    return <VerdictLine level="unknown" title={usageSay().unread} line={cause} action={<Button type="button" size="xs" variant="outline" className={TAP} onClick={onRetry}>{SAY().retry}</Button>} />;
  }
  const v = todayVerdict(view.settings.enabled, view.state);
  const add = v.canAdd && !readOnly && ctl;
  const budgetHref = hashHref(BUDGET_ROUTE, {});
  // On the Budget page the limits are right below: a link to itself would do nothing.
  const limits = v.toLimits && !readOnly && !globalThis.location?.hash?.startsWith(budgetHref);
  return (
    <>
      <VerdictLine level={v.level} title={v.title} line={[v.line, cause].filter(Boolean).join(" · ")}
        action={limits ? <a href={budgetHref} className={cn(buttonVariants({ size: "xs", variant: "outline" }), TAP)}>{SAY().limits}</a>
          : add && <Button type="button" size="xs" variant="outline" className={TAP} disabled={ctl.busy} onClick={ctl.onOverride}>{overrideLabel()}</Button>} />
      {ctl?.error && <span role="alert" className="block text-tone-danger-fg">{ctl.error}</span>}
    </>
  );
}

/** Spent of today's limit; nothing without a limit that pauses. */
export function SpendBar({ view }: { view: BudgetView }) {
  const { state, settings } = view;
  if (!settings.enabled || !(state.limitTodayUsd > 0)) return null;
  const level = todayVerdict(true, state).level;
  const tone: ToneKey = level === "bad" ? "danger" : level === "warn" ? "warning" : "success";
  return (
    <div role="meter" aria-label={SAY().bar(spentText(state))} aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct(state)} className="h-2 max-w-3xl overflow-hidden rounded-full bg-muted">
      <div className={cn("h-full rounded-full", TONE_CLASSES[tone].dot)} style={{ width: `${usedPct(state)}%` }} />
    </div>
  );
}

const LOOK: Record<Suggestion["id"], { Icon: LucideIcon; tone: ToneKey }> = { days: { Icon: TrendingUp, tone: "warning" }, helper: { Icon: Coins, tone: "info" }, leftovers: { Icon: PowerOff, tone: "warning" } };

/** Gone when there is nothing to do. */
export function UsageAdvice({ items }: { items: readonly Suggestion[] }) {
  if (!items.length) return null;
  const t = SAY();
  return (
    <div className="@container min-w-0">
      <Panel icon={Sparkles} title={t.worth}count={items.length}>
        <ul className="flex flex-col gap-1">
          {items.map((s) => (
            <AdviceRow key={s.id} name={s.name} gain="" why={s.why} tone={LOOK[s.id].tone} Icon={LOOK[s.id].Icon} moreLabel={t.more(s.name)}
              main={<a href={s.href} className={cn(buttonVariants({ size: "xs", variant: "outline" }), TAP)}>{s.action}</a>} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}
