import { ChevronLeft, Wallet } from "lucide-react";
import type { ManagersList } from "../../server/managers.types.ts";
import { BudgetLimits } from "@/components/budget.limits.tsx";
import { RoutingSettings } from "@/components/budget.routing.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { todayText } from "@/lib/budget.model.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useBudget, useSmartSave, type BudgetView } from "@/lib/smart.client.ts";

const BACK = "inline-flex min-h-11 items-center gap-1 self-start rounded-sm text-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0";

/** The settings forms for one loaded view. Keyed by the saved settings so the drafts restart after every save. */
export function BudgetSettings({ view, managers, readOnly, busy, save }: {
  view: BudgetView;
  managers: ManagersList["managers"];
  readOnly: boolean;
  busy: boolean;
  save: ReturnType<typeof useSmartSave>["save"];
}) {
  const s = view.smart;
  // Several managers can share a project: tell them apart by the start of their id.
  const rows = managers.map((m) => ({ id: m.id, label: managers.filter((x) => x.cwd === m.cwd).length > 1 ? `${fmtProject(m.cwd)} · ${m.id.slice(0, 8)}` : fmtProject(m.cwd) }));
  return (
    <>
      <p className="text-sm tabular-nums" data-level={view.state.level}>{s.budget.enabled ? todayText(view.state) : "Budget is off: nothing is paused or forced."}</p>
      <BudgetLimits key={JSON.stringify(s.budget)} budget={s.budget} managers={rows} readOnly={readOnly} busy={busy} onSave={save} />
      <RoutingSettings routing={s.routing} planGuard={s.planGuard} readOnly={readOnly} busy={busy} onSave={save} />
    </>
  );
}

/** `#/managers/budget`: limits, routing and plan guard. Saves go through PUT /api/smart with the etag the page loaded. */
export function BudgetPage() {
  const live = useBudget();
  const { busy, failure, warnings, save, reload } = useSmartSave(live);
  const readOnly = useWriteStatus().status !== "write";
  const managers = useApi<ManagersList>("/api/managers");
  return (
    <div className="flex flex-col gap-4">
      <a href={hashHref("/managers")} className={BACK}><ChevronLeft aria-hidden className="size-4" />Managers</a>
      <PageHeader title="Budget" icon={Wallet} description="Daily spend limits and subagent routing." />
      {readOnly && <p className="text-xs text-muted-foreground">Read-only dashboard: settings show but cannot be changed.</p>}
      {failure && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {failure.text}
          {failure.reload && <Button size="sm" variant="outline" onClick={reload} className="max-sm:min-h-11">Reload</Button>}
        </p>
      )}
      {warnings.length > 0 && <p role="status" className="text-xs text-muted-foreground">{warnings.join(" · ")}</p>}
      {live.error && !live.view && (
        <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the budget. {live.error.message} <Button size="xs" variant="outline" onClick={live.reload}>Retry</Button></p>
      )}
      {!live.view && !live.error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {live.view && (
        <BudgetSettings view={live.view} managers={managers.data?.managers ?? []} readOnly={readOnly} busy={busy} save={save} />
      )}
    </div>
  );
}
