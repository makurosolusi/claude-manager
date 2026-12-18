import { useState } from "react";
import { SquarePen } from "lucide-react";
import type { Approval } from "../../host/approvals.ts";
import type { BudgetState } from "../../host/host.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { HomeCard } from "@/components/home.card.tsx";
import { HomeFeed, UsageStrip } from "@/components/home.feed.tsx";
import { HomeTeams, type TeamLive } from "@/components/home.teams.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { FaceStack } from "@/components/face.stack.tsx";
import { teamOf, useTeams } from "@/components/managers.persona.ts";
import { type Ask, type Asking, RowDialogs, RowNoticeBar } from "@/components/managers.dialogs.tsx";
import { NeedsYouStrip } from "@/components/managers.needs.tsx";
import { HostDownPanel, ListSkeleton, ReconnectBanner } from "@/components/managers.states.tsx";
import { ManagerList } from "@/components/managers.list.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { targetNames } from "@/lib/home.draft.ts";
import type { HomeDetail } from "@/lib/home.workers.ts";
import { cn } from "@/lib/cn.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { needsYou } from "@/lib/managers.inbox.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { homeCards, homeFromCwds, sortManagers } from "@/lib/managers.list.ts";
import type { ManagersLive } from "@/lib/managers.live.ts";
import { useRowActions } from "@/lib/managers.row.use.ts";
import { unifiedRows } from "@/lib/managers.unified.ts";
import { useNow } from "@/lib/now.ts";

/** Cards on Home; the rest are one link away. */
export const CARDS_MAX = 6;
const LINK = "inline-flex items-center rounded-sm text-sm underline underline-offset-4 outline-hidden max-sm:min-h-11 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

export interface HomeProps {
  live: Pick<ManagersLive, "data" | "error" | "loading" | "connected" | "activity" | "health" | "reload">;
  detail: Record<string, HomeDetail>;
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  /** Both lists loaded: only then is an empty one really empty. */
  inboxKnown: boolean;
  deviceNames: Record<string, string>;
  budget?: Pick<BudgetState, "perManager">;
  /** The host is down, the owner did not stop it and no manager is known: a first-run note, not a failure. */
  firstRun: boolean;
  canWrite: boolean;
  hostBusy: boolean;
  startError: string | null;
  feed: Parameters<typeof HomeFeed>[0]["feed"];
  usage: Parameters<typeof UsageStrip>[0]["total"];
  onStartHost: () => void;
  onAnswered: () => void;
}

const hostDownOf = (e: Error | undefined) => (e instanceof ManagersApiError && e.startHost ? e : null);

/** Home without its data hooks: who works, what waits for you, what happened. New chat opens Workspace. */
export function HomeView(p: HomeProps) {
  const { live, canWrite } = p;
  const ctl = useRowActions(live.reload);
  const [asking, setAsking] = useState<Asking | null>(null);
  const ask: Ask = (kind, m, workers = 0) => setAsking({ kind, m, workers });
  const now = useNow();
  const others = (live.data?.others ?? []) as OtherRow[];
  // Same truth as the Managers page: running ones (host or terminal) first, saved host managers after them.
  const all = unifiedRows({ managers: live.data?.managers ?? [], others, now, home: homeFromCwds(others.flatMap((o) => (o.cwd ? [o.cwd] : []))) });
  // Stable order (pinned, then newest created): starting or stopping a manager never moves its row; its status badge says it.
  const rows = sortManagers(live.data?.managers ?? []);
  const terminal = all.running.filter((r) => r.source === "terminal");
  const names = targetNames(rows);
  const down = hostDownOf(live.error);
  const up = live.data && !down;
  const teams = useTeams();
  const working = rows.flatMap((m) => (p.detail[m.id]?.workers ?? []).filter((w) => w.status === "running").map((w) => ({ m, w })));
  const teamLive: Record<string, TeamLive> = {};
  for (const r of all.running) {
    const t = teamOf(r.agent, teams);
    if (!t) continue;
    const l = (teamLive[t.id] ??= { running: 0, working: new Set<string>(), calls: [] });
    l.running++;
    const call = rows.find((m) => m.id === r.key)?.callName?.trim();
    if (call) (l.calls as string[]).push(call);
    for (const { m, w } of working) if (m.id === r.key) (l.working as Set<string>).add(w.type);
  }
  const waiting = needsYou(p.approvals, p.requests, rows).length;
  const summary = up ? [plural(all.running.length, "manager") + " running", working.length ? `${plural(working.length, "bot")} working now` : "", waiting ? "" : p.inboxKnown ? "Nothing needs you" : ""].filter(Boolean).join(" · ") : undefined;
  return (
    <div className="flex flex-col gap-4 pb-20 sm:pb-0">
      <PageHeader icon={NAV_ICON.home} title="Home" description={summary} actions={canWrite && <a href={workspaceHref(undefined)} className={cn(buttonVariants({ size: "sm" }), "max-sm:hidden")}><SquarePen aria-hidden />New chat</a>} />
      {down && !p.firstRun && <HostDownPanel cause={p.startError ?? down.serverMessage} canWrite={canWrite} busy={p.hostBusy} onStart={p.onStartHost} stoppedByOwner={down.stoppedByOwner} />}
      {live.error && !down && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load managers. {live.error.message.replace(/\.$/, "")}. <Button size="xs" variant="outline" onClick={live.reload}>Try again</Button></p>}
      {!live.connected && !live.error && <ReconnectBanner />}
      {(p.firstRun || (up && rows.length === 0 && terminal.length === 0)) && (
        <EmptyState bot="manager" title="No managers yet" line="Start a chat: a manager plans the work and hands it to the team." action={canWrite ? { label: "New chat", href: workspaceHref(undefined) } : undefined} />
      )}
      {ctl.notice && <RowNoticeBar notice={ctl.notice} onClose={ctl.clear} />}
      {live.loading && <ListSkeleton />}
      {up && (
        <>
          {waiting > 0 && <NeedsYouStrip approvals={p.approvals} requests={p.requests} managers={rows} deviceNames={p.deviceNames} canWrite={canWrite} onAnswered={p.onAnswered} />}
          {rows.length > 0 && (
            <section aria-labelledby="home-managers" className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="home-managers" className="flex items-center gap-2 text-sm font-semibold">Your managers <span className="font-normal text-muted-foreground">· {all.running.length} running now{all.saved.length > 0 ? ` · ${all.saved.length} not running` : ""}</span></h2>
                <span className="flex items-center gap-3">
                  {working.length > 0 && <span className="flex items-center gap-2 text-xs text-muted-foreground"><FaceStack bots={working.map(({ w }) => ({ name: w.type, presence: "working" as const }))} label="Working now" live size={22} />Working now</span>}
                  <a href={hashHref("/managers")} className={LINK}>{rows.length > CARDS_MAX ? `See all ${rows.length}` : "See all"}</a>
                </span>
              </div>
              <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {homeCards(rows, CARDS_MAX).map((m) => (
                  <HomeCard key={m.id} m={m} name={names[m.id]!} detail={p.detail[m.id]} activity={live.activity[m.id]} health={live.health[m.id]}
                    spentUsd={p.budget?.perManager[m.id]?.spentTodayUsd} canWrite={canWrite} ctl={ctl} ask={ask} teams={teams} />
                ))}
              </ul>
            </section>
          )}
          {terminal.length > 0 && (
            <section aria-labelledby="home-terminal" className="flex flex-col gap-2">
              <h2 id="home-terminal" className="text-sm font-semibold">Running in a terminal <span className="font-normal text-muted-foreground">· {terminal.length}</span></h2>
              <ManagerList rows={terminal} caption="Managers running in a terminal" canWrite={false} ctl={ctl} ask={ask} health={{}} selfWork={{}} busyId={null} onContinue={() => {}} teams={teams} />
            </section>
          )}
        </>
      )}
      {up && <HomeTeams teams={teams} live={teamLive} />}
      <div className="grid items-start gap-4 lg:grid-cols-[2fr_1fr]">
        <HomeFeed feed={p.feed} />
        <UsageStrip total={p.usage} />
      </div>
      {canWrite && <RowDialogs asking={asking} ctl={ctl} onClose={() => setAsking(null)} />}
      {canWrite && <a href={workspaceHref(undefined)} aria-label="New chat" className={cn(buttonVariants(), "fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 h-12 rounded-full px-5 shadow-lg sm:hidden")}><SquarePen aria-hidden />New chat</a>}
    </div>
  );
}
