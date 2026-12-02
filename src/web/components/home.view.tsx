import { useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { BudgetState } from "../../host/host.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { HomeCard } from "@/components/home.card.tsx";
import { HomeComposer, type Folder } from "@/components/home.composer.tsx";
import { HomeFeed, UsageStrip } from "@/components/home.feed.tsx";
import { type Ask, type Asking, RowDialogs, RowNoticeBar } from "@/components/managers.dialogs.tsx";
import { NeedsYouStrip } from "@/components/managers.needs.tsx";
import { HostDownPanel, ListSkeleton, ReconnectBanner } from "@/components/managers.states.tsx";
import { ManagerList } from "@/components/managers.list.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { draftTargets, targetNames, type Draft, type DraftAction } from "@/lib/home.draft.ts";
import type { HomeDetail } from "@/lib/home.workers.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { needsYou } from "@/lib/managers.inbox.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { homeFromCwds, sortManagers } from "@/lib/managers.list.ts";
import type { ManagersLive } from "@/lib/managers.live.ts";
import { useRowActions } from "@/lib/managers.row.use.ts";
import { unifiedRows } from "@/lib/managers.unified.ts";
import { useNow } from "@/lib/now.ts";

/** Cards on Home; the rest are one link away. */
export const CARDS_MAX = 6;
const LINK = "inline-flex items-center rounded-sm text-sm underline underline-offset-4 outline-hidden max-sm:min-h-11 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
export const HOST_DOWN_NOTE = "The host is not running. Start it to send; your text stays here.";

export interface HomeProps {
  live: Pick<ManagersLive, "data" | "error" | "loading" | "connected" | "activity" | "health" | "reload">;
  detail: Record<string, HomeDetail>;
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  /** Both lists loaded: only then is an empty one really empty. */
  inboxKnown: boolean;
  deviceNames: Record<string, string>;
  budget?: Pick<BudgetState, "perManager">;
  /** The host is down, the owner did not stop it and no manager is known: the first-run box, not a failure. */
  firstRun: boolean;
  canWrite: boolean;
  hostBusy: boolean;
  startError: string | null;
  draft: Draft;
  dispatch: (a: DraftAction) => void;
  folders: readonly Folder[];
  feed: Parameters<typeof HomeFeed>[0]["feed"];
  usage: Parameters<typeof UsageStrip>[0]["total"];
  onStartHost: () => void;
  onSend: () => void;
  onAnswered: () => void;
}

const hostDownOf = (e: Error | undefined) => (e instanceof ManagersApiError && e.startHost ? e : null);

/** Home without its data hooks: tell a manager, who works, what waits for you, what happened. */
export function HomeView(p: HomeProps) {
  const { live, canWrite } = p;
  const ctl = useRowActions(live.reload);
  const [asking, setAsking] = useState<Asking | null>(null);
  const ask: Ask = (kind, m, workers = 0) => setAsking({ kind, m, workers });
  const now = useNow();
  const others = (live.data?.others ?? []) as OtherRow[];
  // Same truth as the Managers page: running ones (host or terminal) first, saved host managers after them.
  const all = unifiedRows({ managers: live.data?.managers ?? [], others, now, home: homeFromCwds(others.flatMap((o) => (o.cwd ? [o.cwd] : []))) });
  const runningIds = new Set(all.running.map((r) => r.key));
  const rows = sortManagers(live.data?.managers ?? []).sort((a, b) => Number(runningIds.has(b.id)) - Number(runningIds.has(a.id)));
  const terminal = all.running.filter((r) => r.source === "terminal");
  const names = targetNames(rows);
  const down = hostDownOf(live.error);
  const up = live.data && !down;
  // A draft keeps its box while the host is down or the list cannot be read, so its text is never lost.
  const composer = canWrite && (up || p.firstRun || p.draft.text !== "");
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.home} title="Home" />
      {down && !p.firstRun && <HostDownPanel cause={p.startError ?? down.serverMessage} canWrite={canWrite} busy={p.hostBusy} onStart={p.onStartHost} stoppedByOwner={down.stoppedByOwner} />}
      {live.error && !down && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load managers. {live.error.message.replace(/\.$/, "")}. <Button size="xs" variant="outline" onClick={live.reload}>Try again</Button></p>}
      {!live.connected && !live.error && <ReconnectBanner />}
      {composer && <HomeComposer draft={p.draft} dispatch={p.dispatch} targets={draftTargets(rows, p.draft)} folders={p.folders} blocked={down && !p.firstRun ? HOST_DOWN_NOTE : null} onSend={p.onSend} />}
      {ctl.notice && <RowNoticeBar notice={ctl.notice} onClose={ctl.clear} />}
      {live.loading && <ListSkeleton />}
      {up && (
        <>
          {needsYou(p.approvals, p.requests, rows).length > 0
            ? <NeedsYouStrip approvals={p.approvals} requests={p.requests} managers={rows} deviceNames={p.deviceNames} canWrite={canWrite} onAnswered={p.onAnswered} />
            : p.inboxKnown && <p className="text-sm text-muted-foreground">Nothing needs you.</p>}
          {rows.length > 0 && (
            <section aria-labelledby="home-managers" className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h2 id="home-managers" className="text-sm font-semibold">Managers <span className="font-normal text-muted-foreground">· {all.running.length} running now{all.saved.length > 0 ? ` · ${all.saved.length} not running` : ""}</span></h2>
                <a href={hashHref("/managers")} className={LINK}>{rows.length > CARDS_MAX ? `See all ${rows.length}` : "See all"}</a>
              </div>
              <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {rows.slice(0, CARDS_MAX).map((m) => (
                  <HomeCard key={m.id} m={m} name={names[m.id]!} detail={p.detail[m.id]} activity={live.activity[m.id]} health={live.health[m.id]}
                    spentUsd={p.budget?.perManager[m.id]?.spentTodayUsd} canWrite={canWrite} ctl={ctl} ask={ask} />
                ))}
              </ul>
            </section>
          )}
          {rows.length === 0 && !canWrite && terminal.length === 0 && <p className="text-sm text-muted-foreground">No managers yet.</p>}
          {terminal.length > 0 && (
            <section aria-labelledby="home-terminal" className="flex flex-col gap-2">
              <h2 id="home-terminal" className="text-sm font-semibold">Running in a terminal <span className="font-normal text-muted-foreground">· {terminal.length}</span></h2>
              <ManagerList rows={terminal} caption="Managers running in a terminal" canWrite={false} ctl={ctl} ask={ask} health={{}} selfWork={{}} busyId={null} onContinue={() => {}} />
            </section>
          )}
        </>
      )}
      <HomeFeed feed={p.feed} />
      <UsageStrip total={p.usage} />
      {canWrite && <RowDialogs asking={asking} ctl={ctl} onClose={() => setAsking(null)} />}
    </div>
  );
}
