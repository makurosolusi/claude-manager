import { useState } from "react";
import { Bot, Plus } from "lucide-react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import type { Failure } from "@/components/managers.failure.tsx";
import { type Asking, type Ask, RowDialogs, RowNoticeBar } from "@/components/managers.dialogs.tsx";
import { HostHealthStrip } from "@/components/managers.host.health.tsx";
import { NeedsYouStrip } from "@/components/managers.needs.tsx";
import { EmptyManagers, HostDownPanel, ListSkeleton, ReadOnlyHint, ReconnectBanner } from "@/components/managers.states.tsx";
import { ManagerCards, ManagersTable, type ManagersViewProps } from "@/components/managers.table.tsx";
import { SummaryStrip, type HostState } from "@/components/managers.summary.tsx";
import { TerminalManagers } from "@/components/managers.terminal.list.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { BudgetCtl } from "@/lib/budget.model.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { attentionItems, terminalManagers, type OtherRow } from "@/lib/managers.attention.ts";
import { homeFromCwds, sortManagers } from "@/lib/managers.list.ts";
import type { ManagersLive } from "@/lib/managers.live.ts";
import { useRowActions } from "@/lib/managers.row.use.ts";
import { useNow } from "@/lib/now.ts";
import { useSelfWork } from "@/lib/selfwork.ts";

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
  /** Host down with no managers known: the empty state (New manager starts the host) instead of the Start host panel. */
  idle?: boolean;
  busyId: string | null;
  otherFail: (Failure & { sessionId: string }) | null;
  onStartHost: () => void;
  onNew: () => void;
  onContinue: (o: OtherRow, opts?: ContinueOpts) => void;
  onAnswered: () => void;
  /** Dismiss a host-level warning by code; without it the strip shows no button. */
  onDismiss?: (code: string) => void;
  /** Today's spend against the daily limit; hidden while loading or when the budget is off. */
  budget?: BudgetCtl;
  /** Today's spend per manager. */
  spent?: ManagersViewProps["spent"];
}

const hostOf = (s: ManagersViewState["live"]): HostState => (s.error ? "stopped" : !s.connected ? "reconnecting" : "running");

/** The Managers page without its data hooks: header, summary, states, Needs-you strip, the managers table or cards, managers in a terminal. */
export function ManagersView(p: ManagersViewState) {
  const { live, canWrite } = p;
  const now = useNow();
  const ctl = useRowActions(live.reload);
  const [asking, setAsking] = useState<Asking | null>(null);
  const ask: Ask = (kind, m, workers = 0) => setAsking({ kind, m, workers });
  const rows = sortManagers(live.data?.managers ?? []);
  const others = (live.data?.others ?? []) as OtherRow[];
  const selfWork = useSelfWork(rows.map((m) => m.id));
  const hostDown = live.error instanceof ManagersApiError && live.error.startHost;
  const byOwner = hostDown && live.error instanceof ManagersApiError && live.error.stoppedByOwner;
  const attention = attentionItems(p.approvals, p.requests, rows, others, now);
  const table = { rows, home: homeFromCwds(rows.map((m) => m.cwd)), summaries: live.summaries, spent: p.spent, health: live.health, selfWork, canWrite, ctl, ask };

  return (
    <div className="flex flex-col gap-4 pb-20 md:pb-0">
      <PageHeader
        title="Managers"
        icon={Bot}
        description="Managers plan work and hand it to workers. Your main Claude session is one too."
        actions={canWrite && <Button onClick={p.onNew} className="hidden md:inline-flex"><Plus aria-hidden />New manager</Button>}
      />
      {p.readOnly && <ReadOnlyHint />}
      {ctl.notice && <RowNoticeBar notice={ctl.notice} onClose={ctl.clear} />}
      {/* Spend comes from the database, so the budget shows even while the host is down. */}
      {!live.loading && <SummaryStrip host={hostOf(live)} budget={p.budget} attention={attention} canWrite={canWrite} />}
      {!live.connected && !live.error && <ReconnectBanner />}
      {hostDown && (!p.idle || byOwner) && <HostDownPanel cause={p.startError ?? live.error!.message} canWrite={canWrite} busy={p.hostBusy} onStart={p.onStartHost} stoppedByOwner={byOwner} />}
      {hostDown && p.idle && !byOwner && (
        <>
          {p.startError && <p role="alert" className="text-sm text-tone-danger-fg">{p.startError}</p>}
          <EmptyManagers canWrite={canWrite} onNew={p.onNew} />
        </>
      )}
      {live.error && !hostDown && (
        <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load managers. {live.error.message.replace(/\.$/, "")}. <Button size="xs" variant="outline" onClick={live.reload} className="max-sm:min-h-11">Try again</Button></p>
      )}
      {live.loading && <ListSkeleton />}
      {live.data && !hostDown && (
        <>
          <HostHealthStrip warnings={live.data.hostHealth ?? []} canWrite={canWrite} onDismiss={p.onDismiss} />
          <NeedsYouStrip approvals={p.approvals} requests={p.requests} managers={rows} deviceNames={p.deviceNames} canWrite={canWrite} onAnswered={p.onAnswered} />
          {rows.length === 0 ? <EmptyManagers canWrite={canWrite} onNew={p.onNew} /> : (
            <section aria-labelledby="hosted-h" className="flex flex-col gap-2">
              <h2 id="hosted-h" className="text-sm font-semibold">Managers on this host</h2>
              <ManagersTable {...table} />
              <ManagerCards {...table} />
            </section>
          )}
          <TerminalManagers rows={terminalManagers(others, rows)} canWrite={canWrite} busyId={p.busyId} fail={p.otherFail} onContinue={p.onContinue} />
        </>
      )}
      {canWrite && <RowDialogs asking={asking} ctl={ctl} onClose={() => setAsking(null)} />}
      {canWrite && (
        <Button onClick={p.onNew} aria-label="New manager" className="fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 h-12 rounded-full px-5 shadow-lg md:hidden"><Plus aria-hidden />New manager</Button>
      )}
    </div>
  );
}
