import { CirclePause, Play } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { budgetFreeText, budgetStopText, cutMidWork, stoppedByBudget } from "@/lib/budget.stop.ts";
import { BUDGET_ROUTE } from "@/lib/budget.model.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { SessionSmart } from "@/lib/smart.client.ts";
import { BUDGET_OVERRIDE_STEP_USD } from "../../config/config.smart.ts";
import { words } from "../../lang/lang.ts";

const LINK = "inline-flex min-h-8 items-center rounded-md border bg-background px-3 text-xs font-medium text-foreground outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

const SAY = words(
  { goOn: "Go on", today: (usd: number) => `+$${usd} for today`, open: "Open budget" },
  { goOn: "Lanjutkan", today: (usd) => `+$${usd} untuk hari ini`, open: "Buka anggaran" },
);

/**
 * The one message of a chat the spending limit stopped: why, and the button that ends it (the budget page's own "+$5 today"). Once the
 * limit holds it no more, "Go on" for work that was cut and did not go on by itself (host/budget.go.on.ts).
 */
export function BudgetStrip({ manager: m, smart, readOnly, busy, onGoOn }: {
  manager: Pick<ManagerRecord, "id" | "status" | "exit" | "lastError">; smart: Pick<SessionSmart, "budget" | "extraTodayUsd">; readOnly: boolean; busy: boolean; onGoOn: () => void;
}) {
  if (!stoppedByBudget(m)) return null;
  if (m.exit?.lifted) {
    if (!cutMidWork(m)) return null;
    return (
      <Strip tone="info" icon={Play} action={readOnly ? undefined : <Button size="sm" disabled={busy} onClick={onGoOn} className="max-sm:min-h-11">{SAY().goOn}</Button>}>
        {budgetFreeText(smart.extraTodayUsd ?? 0)}
      </Strip>
    );
  }
  const ctl = smart.budget;
  const { text, canAdd } = budgetStopText(ctl?.state, m.id);
  return (
    <Strip tone="warning" icon={CirclePause} action={canAdd && ctl && !readOnly
      ? <Button size="sm" disabled={ctl.busy} onClick={ctl.onOverride} className="max-sm:min-h-11">{SAY().today(BUDGET_OVERRIDE_STEP_USD)}</Button>
      : <a href={hashHref(BUDGET_ROUTE)} className={LINK}>{SAY().open}</a>}>
      {text}
      {ctl?.error && <span role="alert" className="block text-tone-danger-fg">{ctl.error}</span>}
    </Strip>
  );
}
