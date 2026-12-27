import { useState, type ReactNode } from "react";
import { Bot, Plus } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import { FailurePanel, type Failure } from "@/components/managers.failure.tsx";
import { type Asking, type Ask, RowDialogs, RowNoticeBar } from "@/components/managers.dialogs.tsx";
import { HostHealthStrip } from "@/components/managers.host.health.tsx";
import { NeedsSection } from "@/components/needs.list.tsx";
import { liveWorkers, ManagerList } from "@/components/managers.list.tsx";
import { ManagerPeek } from "@/components/managers.peek.tsx";
import { useTeams } from "@/components/managers.persona.ts";
import { VIEW_SAY } from "@/components/managers.page.words.ts";
import { RunningSection, SavedSection } from "@/components/managers.sections.tsx";
import { EmptyManagers, HostDownPanel, ListSkeleton, ReadOnlyHint, ReconnectBanner } from "@/components/managers.states.tsx";
import { SummaryStrip, type HostState } from "@/components/managers.summary.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { BudgetState } from "../../host/host.types.ts";
import type { BudgetCtl } from "@/lib/budget.model.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { attentionItems, type OtherRow } from "@/lib/managers.attention.ts";
import { useLine } from "@/lib/line.ts";
import { useDropSign } from "@/lib/line.sign.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { homeFromCwds, sortManagers } from "@/lib/managers.list.ts";
import type { ManagersLive } from "@/lib/managers.live.ts";
import { useRowActions } from "@/lib/managers.row.use.ts";
import { unifiedRows, type UnifiedRow } from "@/lib/managers.unified.ts";
import { useNow } from "@/lib/now.ts";
import { useSelfWork } from "@/lib/selfwork.ts";

export interface ManagersViewState {
  live: Pick<ManagersLive, "data" | "error" | "loading" | "connected" | "summaries" | "health" | "reload">;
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
  /** Dismiss a host-level warning by code; without it the strip shows no button. */
  onDismiss?: (code: string) => void;
  /** Today's spend against the daily limit; hidden while loading or when the budget is off. */
  budget?: BudgetCtl;
  /** What all chats cost today, from the database; undefined until known. */
  spentToday?: number;
  /** The last read of the spend failed. */
  spendFailed?: boolean;
  /** Today's spend per manager. */
  spent?: BudgetState["perManager"];
  /** Secondary header controls (the Autopilot settings popover), left of New manager. */
  settings?: ReactNode;
  /** Workers per host manager id (faces in rows, the summary and the peek); absent = counts only. */
  workersOf?: Record<string, readonly WorkerView[] | undefined>;
}

/** Saved managers listed in the first group; the rest wait in a collapsed "older" group so a long history never fills the page. */
const SAVED_FIRST = 20;

const hostOf = (s: ManagersViewState["live"], lost: boolean, dropped: boolean): HostState => (lost ? "away" : s.error ? "stopped" : dropped ? "reconnecting" : "running");

/** The Managers page without its data hooks: header, summary, states, the "Needs you" list, Running now and Saved managers. */
export function ManagersView(p: ManagersViewState) {
  const { live, canWrite } = p;
  const now = useNow();
  const ctl = useRowActions(live.reload);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  const teams = useTeams();
  const ask: Ask = (kind, m, workers = 0) => setAsking({ kind, m, workers });
  const rows = sortManagers(live.data?.managers ?? []);
  const others = (live.data?.others ?? []) as OtherRow[];
  const selfWork = useSelfWork(rows.map((m) => m.id));
  const hostDown = live.error instanceof ManagersApiError && live.error.startHost;
  const byOwner = hostDown && live.error instanceof ManagersApiError && live.error.stoppedByOwner;
  const attention = attentionItems(useNeeds(), rows, others);
  const home = homeFromCwds([...rows.map((m) => m.cwd), ...others.flatMap((o) => (o.cwd ? [o.cwd] : []))]);
  const { running, saved } = unifiedRows({ managers: rows, others, now, home, summaries: live.summaries, spent: p.spent });
  const list = { canWrite, ctl, ask, health: live.health, selfWork, busyId: p.busyId, onContinue: p.onContinue, teams, workersOf: p.workersOf, onPeek: (r: UnifiedRow) => setPeek(r.key) };
  const peeked = [...running, ...saved].find((r) => r.key === peek) ?? null;
  const working = running.flatMap((r) => (r.m ? liveWorkers(p.workersOf?.[r.m.id] as WorkerView[] | undefined) : []))
    .filter((w) => w.status === "running").map((w) => ({ name: w.type, presence: "working" as const }));
  // Helpers a row counts whose list was not read: the tile has no face for them, so it must not say nobody works.
  const helpers = running.reduce((n, r) => n + (r.m && p.workersOf?.[r.m.id] ? 0 : r.workers ?? 0), 0);
  const failed = p.otherFail ? others.find((o) => o.sessionId === p.otherFail!.sessionId) : undefined;
  const t = VIEW_SAY();
  const { lost } = useLine();
  // Only the socket is down. A lost line is said by the status bar or the top bar's chip, not here a second time.
  const dropped = useDropSign(!live.connected);

  return (
    <div className="flex flex-col gap-4 pb-20 md:pb-0">
      <PageHeader
        title={t.title}
        icon={Bot}
        description={t.description}
        actions={<>{p.settings}{canWrite && <Button onClick={p.onNew} className="hidden md:inline-flex"><Plus aria-hidden />{t.newManager}</Button>}</>}
      />
      <div className="flex flex-col gap-4">
        {p.readOnly && <ReadOnlyHint />}
        {ctl.notice && <RowNoticeBar notice={ctl.notice} onClose={ctl.clear} />}
        {/* Spend comes from the database, so the budget shows even while the host is down. */}
        {!live.loading && <SummaryStrip host={hostOf(live, lost, dropped)} budget={p.budget} attention={attention} canWrite={canWrite} working={working} helpers={helpers} costUsd={p.spentToday} costFailed={p.spendFailed}{...(live.data && !hostDown ? { running: running.length } : {})} />}
        {dropped && !live.error && <ReconnectBanner />}
        {hostDown && (!p.idle || byOwner) && <HostDownPanel cause={p.startError ?? live.error!.message} canWrite={canWrite} busy={p.hostBusy} onStart={p.onStartHost} stoppedByOwner={byOwner} />}
        {hostDown && p.idle && !byOwner && (
          <>
            {p.startError && <p role="alert" className="text-sm text-tone-danger-fg">{p.startError}</p>}
            <EmptyManagers canWrite={canWrite} onNew={p.onNew} />
          </>
        )}
        {live.error && !hostDown && (
          <p role="alert" className="text-sm text-tone-danger-fg">{t.loadFailed(live.error.message.replace(/\.$/, ""))} <Button size="xs" variant="outline" onClick={live.reload} className="max-sm:min-h-11">{t.retry}</Button></p>
        )}
        {/* What the summary counts as "Needs you", all of it, also while the host is down. The endless limit: no heading over an empty list. */}
        <NeedsSection readOnly={!canWrite} limit={Infinity} onDone={live.reload} />
        {live.loading && <ListSkeleton />}
        {live.data && !hostDown && (
          <>
            <HostHealthStrip warnings={live.data.hostHealth ?? []} canWrite={canWrite} onDismiss={p.onDismiss} />
            {p.otherFail && <FailurePanel fail={p.otherFail} busy={p.busyId !== null} onSuspend={(id) => failed && p.onContinue(failed, { suspend: id })} onFork={failed && (() => p.onContinue(failed, { forceFork: true }))} />}
            {rows.length === 0 && running.length === 0 ? <EmptyManagers canWrite={canWrite} onNew={p.onNew} /> : (
              <>
                <RunningSection {...list} rows={running} onNew={p.onNew} />
                <SavedSection {...list} rows={saved.slice(0, SAVED_FIRST)} />
                {saved.length > SAVED_FIRST && (
                  <details className="rounded-lg bg-card">
                    <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 py-2 text-sm font-semibold outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
                      {t.older}<span className="font-normal text-muted-foreground tabular-nums">{saved.length - SAVED_FIRST}</span>
                    </summary>
                    <div className="border-t p-3"><ManagerList {...list} rows={saved.slice(SAVED_FIRST)} caption={t.older} /></div>
                  </details>
                )}
              </>
            )}
          </>
        )}
      </div>
      {canWrite && <RowDialogs asking={asking} ctl={ctl} onClose={() => setAsking(null)} />}
      <ManagerPeek row={peeked} teams={teams} workers={peeked?.m ? p.workersOf?.[peeked.m.id] : undefined} onClose={() => setPeek(null)} health={live.health} selfWork={selfWork} ctl={ctl} canWrite={canWrite} />
      {canWrite && (
        <Button onClick={p.onNew} aria-label={t.newManager} className="fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 h-12 rounded-full px-5 shadow-lg md:hidden"><Plus aria-hidden />{t.newManager}</Button>
      )}
    </div>
  );
}
