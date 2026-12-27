import { CircleAlert, Leaf, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { BUDGET_ROUTE, isPaused, LEVEL_TONE, levelFor, levelNote, overrideLabel, todayText, usedPct, type BudgetCtl } from "@/lib/budget.model.ts";
import { words } from "../../lang/lang.ts";

interface Props {
  budget: BudgetCtl;
  /** Dashboard is read-only: the numbers show, the "+$5 today" button does not. */
  readOnly: boolean;
  /** Session header: show this manager's level (it may have its own limit). */
  managerId?: string;
  className?: string;
}

const SAY = words({ budget: "Budget", used: "Budget used today", settings: "Budget settings" }, { budget: "Anggaran", used: "Anggaran terpakai hari ini", settings: "Pengaturan anggaran" });

/** "Today $4.20 of $20.00" with a fill bar; when paused "Paused by budget" with +$5 today and a link to the budget page. */
export function BudgetBar({ budget: b, readOnly, managerId, className }: Props) {
  const level = levelFor(b.state, managerId);
  const tone = LEVEL_TONE[level];
  const note = levelNote(level);
  const pct = usedPct(b.state);
  return (
    <div role="group" aria-label={SAY().budget} data-level={level} className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs", className)}>
      <span className="font-medium whitespace-nowrap tabular-nums">{todayText(b.state)}</span>
      <span role="meter" aria-label={SAY().used} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:w-40">
        <span className={cn("block h-full rounded-full", TONE_CLASSES[tone].dot)} style={{ width: `${pct}%` }} />
      </span>
      {note && <ToneBadge tone={tone} icon={isPaused(level) ? CircleAlert : Leaf}>{note}</ToneBadge>}
      {isPaused(level) && !readOnly && (
        <Button size="sm" variant="outline" disabled={b.busy} onClick={b.onOverride} className="max-sm:min-h-11">{overrideLabel()}</Button>
      )}
      <a
        href={hashHref(BUDGET_ROUTE)}
        className="inline-flex min-h-11 items-center rounded-sm text-muted-foreground underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0"
      >
        {SAY().settings}
      </a>
      {b.error && <span role="alert" className="w-full text-tone-danger-fg"><LineMark icon={TriangleAlert} small />{b.error}</span>}
    </div>
  );
}
