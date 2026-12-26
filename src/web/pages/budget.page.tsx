import { Wallet } from "lucide-react";
import type { ManagersList } from "../../server/managers.types.ts";
import { GoOnAfterPause } from "@/components/budget.go.on.tsx";
import { BudgetLimits } from "@/components/budget.limits.tsx";
import { useSaved } from "@/components/budget.panel.tsx";
import { RoutingSettings } from "@/components/budget.routing.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SpendBar, UsageVerdict } from "@/components/usage.answer.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { fmtProject } from "@/lib/format.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { useBudget, useBudgetCtl, useSmartSave, type BudgetView } from "@/lib/smart.client.ts";
import { chatTitle } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    about: "Daily spend limits and helper routing.", readOnly: "Read-only dashboard: settings show but cannot be changed.",
    reload: "Reload", failed: (why: string) => `Couldn't load the budget. ${why}`, retry: "Retry", loading: "Loading…",
  },
  {
    about: "Batas biaya harian dan routing helper.", readOnly: "Dashboard hanya-baca: pengaturan terlihat tetapi tidak bisa diubah.",
    reload: "Muat ulang", failed: (why) => `Anggaran gagal dimuat. ${why}`, retry: "Coba lagi", loading: "Memuat…",
  },
);

/** The settings forms for one loaded view. The limits are keyed by the saved settings so the drafts restart after every save. */
export function BudgetSettings({ view, managers, readOnly, busy, save }: {
  view: BudgetView;
  managers: ManagersList["managers"];
  readOnly: boolean;
  busy: boolean;
  save: ReturnType<typeof useSmartSave>["save"];
}) {
  const s = view.smart;
  const limits = useSaved(save); // held here: the card below restarts after a save
  const rows = managers.map((m) => ({ id: m.id, label: chatTitle(m), detail: `${callNameOf(m)} · ${fmtProject(m.cwd)}` }));
  return (
    <>
      <SpendBar view={view} />
      <BudgetLimits key={JSON.stringify(s.budget)} budget={s.budget} managers={rows} readOnly={readOnly} busy={busy} saved={limits.saved} onSave={limits.save} />
      <GoOnAfterPause goOn={s.goOn} readOnly={readOnly} busy={busy} onSave={save} />
      <RoutingSettings routing={s.routing} planGuard={s.planGuard} readOnly={readOnly} busy={busy} onSave={save} />
    </>
  );
}

/** Settings › Budget: limits, routing and plan guard. Saves go through PUT /api/smart with the etag the page loaded. */
export function BudgetPage() {
  const live = useBudget();
  const { busy, failure, warnings, save, reload } = useSmartSave(live);
  const readOnly = useWriteStatus().status !== "write";
  const managers = useApi<ManagersList>("/api/managers");
  const ctl = useBudgetCtl(live);
  const t = SAY();
  return (
    <div className="flex flex-col gap-4">
      {/* A failed read is said once, below with its Retry. */}
      <PageHeader title="Budget" icon={Wallet} description={<UsageVerdict view={live.view} onRetry={live.reload} ctl={ctl} readOnly={readOnly} loading={t.about} />} />
      {readOnly && <p className="text-xs text-muted-foreground">{t.readOnly}</p>}
      {failure && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {failure.text}
          {failure.reload && <Button size="sm" variant="outline" onClick={reload} className="max-sm:min-h-11">{t.reload}</Button>}
        </p>
      )}
      {warnings.length > 0 && <p role="status" className="text-xs text-muted-foreground">{warnings.join(" · ")}</p>}
      {live.error && !live.fresh && (
        <p role="alert" className="text-sm text-tone-danger-fg">{t.failed(live.error.message)} <Button size="xs" variant="outline" onClick={live.reload}>{t.retry}</Button></p>
      )}
      {!live.view && !live.error && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {live.view && (
        // Shown from an earlier visit: read it at once, change it after this visit's read.
        <fieldset disabled={!live.fresh} className="contents">
          <BudgetSettings view={live.view} managers={managers.data?.managers ?? []} readOnly={readOnly} busy={busy} save={save} />
        </fieldset>
      )}
    </div>
  );
}
