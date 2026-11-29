import { Bot, Plus, Smartphone } from "lucide-react";
import type { Approval } from "../../host/approvals.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { BudgetBar } from "@/components/budget.bar.tsx";
import { HostHealthStrip } from "@/components/managers.host.health.tsx";
import { ManagerCards, ManagersTable } from "@/components/managers.table.tsx";
import { NeedsYouStrip } from "@/components/managers.needs.tsx";
import type { Failure } from "@/components/managers.failure.tsx";
import { OwnWorkSection } from "@/components/managers.selfwork.section.tsx";
import { OtherSessions } from "@/components/managers.others.tsx";
import { EmptyManagers, HostDownPanel, ListSkeleton, ReadOnlyHint, ReconnectBanner } from "@/components/managers.states.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { BudgetCtl } from "@/lib/budget.model.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { homeFromCwds, sortManagers } from "@/lib/managers.list.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import type { ManagersLive } from "@/lib/managers.live.ts";

export interface ManagersViewState {
  live: Pick<ManagersLive, "data" | "error" | "loading" | "connected" | "summaries" | "health" | "reload">;
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  deviceNames: Record<string, string>;
  canWrite: boolean;
  /** The server said this dashboard cannot write (shows the CLI hint); false while still checking. */
  readOnly: boolean;
  hostBusy: boolean;
  /** Why the last host start failed; shown instead of the list error. */
  startError?: string | null;
  /** No managers are known: a down host shows the empty state (New manager starts it) instead of the Start host panel. */
  idle?: boolean;
  busyId: string | null;
  otherFail: (Failure & { sessionId: string }) | null;
  onStartHost: () => void;
  onNew: () => void;
  onDevices: () => void;
  onContinue: (o: OutsideSession, opts?: ContinueOpts) => void;
  onAnswered: () => void;
  /** Dismiss a host-level warning by code; without it the strip shows no button. */
  onDismiss?: (code: string) => void;
  /** Today's spend against the daily limit; hidden while loading or when the budget is off. */
  budget?: BudgetCtl;
}

const dotOf = (s: ManagersViewState["live"]) => (s.error ? { tone: "danger", label: "Host down" } as const : !s.connected ? { tone: "warning", label: "Reconnecting" } as const : { tone: "success", label: "Host running" } as const);

/** The Managers page without its data hooks: header, states, Needs-you strip, table or cards, other sessions. */
export function ManagersView(p: ManagersViewState) {
  const { live, canWrite } = p;
  const rows = sortManagers(live.data?.managers ?? []);
  const home = homeFromCwds(rows.map((m) => m.cwd));
  const dot = dotOf(live);
  const hostDown = live.error instanceof ManagersApiError && live.error.startHost;
  const byOwner = hostDown && live.error instanceof ManagersApiError && live.error.stoppedByOwner;
  const view = { rows, home, summaries: live.summaries, health: live.health };

  return (
    <div className="flex flex-col gap-4 pb-20 md:pb-0">
      <PageHeader
        title="Managers"
        icon={Bot}
        description="Managers running on this machine. Continue them from any device."
        actions={
          <>
            <span role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden className={cn("size-2 rounded-full", TONE_CLASSES[dot.tone].dot)} />{dot.label}</span>
            {canWrite && <Button variant="outline" onClick={p.onDevices}><Smartphone aria-hidden />Devices</Button>}
            {canWrite && <Button onClick={p.onNew} className="hidden md:inline-flex"><Plus aria-hidden />New manager</Button>}
          </>
        }
      />
      {p.readOnly && <ReadOnlyHint />}
      {/* Spend comes from the database, so the bar shows even while the host is down. */}
      {p.budget && <BudgetBar budget={p.budget} readOnly={!canWrite} className="rounded-lg border bg-card px-3 py-2" />}
      {!live.connected && !live.error && <ReconnectBanner />}
      {hostDown && (!p.idle || byOwner) && <HostDownPanel cause={p.startError ?? live.error!.message} canWrite={canWrite} busy={p.hostBusy} onStart={p.onStartHost} stoppedByOwner={byOwner} />}
      {hostDown && p.idle && !byOwner && (
        <>
          {p.startError && <p role="alert" className="text-sm text-tone-danger-fg">{p.startError}</p>}
          <EmptyManagers canWrite={canWrite} onNew={p.onNew} />
        </>
      )}
      {live.error && !hostDown && (
        <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load managers. {live.error.message} <Button size="xs" variant="outline" onClick={live.reload} className="max-sm:min-h-11">Try again</Button></p>
      )}
      {live.loading && <ListSkeleton />}
      {live.data && !hostDown && (
        <>
          <HostHealthStrip warnings={live.data.hostHealth ?? []} canWrite={canWrite} onDismiss={p.onDismiss} />          <NeedsYouStrip approvals={p.approvals} requests={p.requests} managers={rows} deviceNames={p.deviceNames} canWrite={canWrite} onAnswered={p.onAnswered} />
          {rows.length === 0 ? <EmptyManagers canWrite={canWrite} onNew={p.onNew} /> : <><ManagersTable {...view} /><ManagerCards {...view} /></>}
          <OwnWorkSection managers={rows} others={live.data.others} />
          <OtherSessions others={live.data.others} canWrite={canWrite} busyId={p.busyId} fail={p.otherFail} onContinue={p.onContinue} />
        </>
      )}
      {canWrite && (
        <Button onClick={p.onNew} aria-label="New manager" className="fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 h-12 rounded-full px-5 shadow-lg md:hidden"><Plus aria-hidden />New manager</Button>
      )}
    </div>
  );
}
