import { ArrowRight, Info, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { leadHref, leadLine } from "@/components/division.card.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { StatStrip, type StatItem } from "@/components/kpi.card.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { useLiveBots, type LiveBot } from "@/lib/agents.live.ts";
import { useApi } from "@/lib/api.client.ts";
import { botName } from "@/lib/bot.persona.ts";
import { DECISION_BADGE, DECISIONS_PATH, type DecisionsResponse } from "@/lib/decisions.client.ts";
import { divisionActivity } from "@/lib/divisions.list.ts";
import { agentHref } from "@/lib/divisions.team.ts";
import { isRunning } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { managerStatus } from "@/lib/managers.status.ts";

/** Decisions read to find this division's recent ones (the log's own page cap). */
const ACTIVITY_SCAN = 200;
const ACTIVITY_SHOWN = 5;
/** Share of the roster limit from which the Agents stat says how close it is. */
const LIMIT_NEAR = 0.8;
const LINK = "rounded-sm underline-offset-4 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** The Agents stat's hint: over the recommended size, near the hard limit, or nothing (the limit alone is not news). */
export function rosterNote(n: number, limits: { warn: number; max: number }): string | undefined {
  if (n > limits.warn) return DIV_SAY().overRecommend(limits.warn);
  return n >= Math.ceil(limits.max * LIMIT_NEAR) ? DIV_SAY().upTo(limits.max) : undefined;
}

/** Days without a manager event after which the Overview says the division did no work. */
export const QUIET_DAYS = 30;

/** True when none of the division's managers did anything in the last QUIET_DAYS days. */
export const quietSince = (mine: readonly Pick<ManagerRow, "lastEventAt" | "createdAt">[], now: number): boolean =>
  mine.every((m) => Date.parse(m.lastEventAt ?? m.createdAt) < now - QUIET_DAYS * 86_400_000);

/** The facts of a division that say something: a zero is left out. The team's size shows on its panel, so it is a tile only with a limit note. */
export function overviewStats({ division: d, limits, managers, working, tabHref }: Props & { working: readonly string[] }): StatItem[] {
  const say = DIV_SAY();
  const running = managers?.filter((m) => m.agent === d.agent && isRunning(m)).length;
  const note = rosterNote(d.roster.length, limits);
  return [
    ...(note ? [{ label: say.agentsStat, icon: NAV_ICON.roles, value: d.roster.length, hint: note, href: tabHref("team"), tone: d.roster.length > limits.warn ? "warning" as const : undefined }] : []),
    ...(working.length ? [{ label: say.workingNow, icon: NAV_ICON.agents, value: working.length, tone: "info" as const, hint: working.map((n) => botName(n)).join(", ") }] : []),
    ...(running !== 0 ? [{ label: say.runningStat, icon: NAV_ICON.managers, value: managers === null ? "—" : running ?? "…", hint: managers === null ? say.unreadable : undefined }] : []),
    ...(d.projects.length ? [{ label: say.usingIt, icon: UI_ICON.project, value: d.projects.length, href: tabHref("projects") }] : []),
  ];
}

interface Props {
  division: DivisionView;
  limits: { warn: number; max: number };
  /** All managers; undefined while loading, null when the list could not be read. */
  managers: ManagerRow[] | null | undefined;
  /** Link to another tab of this page. */
  tabHref: (tab: string) => string;
}

/** The team as an org row: the manager (live, linking to its profile) leading every member, each ringed by what it is doing now. */
function OrgRow({ d, live, tabHref }: { d: DivisionView; live: ReadonlyMap<string, LiveBot>; tabHref: (tab: string) => string }) {
  const say = DIV_SAY();
  return (
    <Panel title={say.team} count={d.roster.length} action={<a href={tabHref("team")} className="text-xs text-muted-foreground hover:text-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{say.manageTeam}</a>}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
        <div className="flex shrink-0 items-center gap-3">
          <BotIdentity name="manager" manager size="lg" presence={live.get(d.agent)?.presence ?? "offline"} line={leadLine(d, live)} href={leadHref(d)} />
          <ArrowRight aria-hidden className="size-4 text-muted-foreground max-lg:rotate-90" />
        </div>
        {d.roster.length === 0
          ? <EmptyState size="compact" bot="manager" title={say.nobodyTitle} line={say.nobodyLine} action={{ label: say.addAgents, href: tabHref("team") }} />
          : (
            <ul aria-label={say.teamOf(d.name)}className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {d.roster.map((name) => {
                const bot = live.get(name);
                return (
                  <li key={name} className="flex min-h-12 min-w-0 items-center rounded-lg border px-2.5 py-1.5" data-live={bot?.presence}>
                    <BotIdentity name={name} presence={bot?.presence} href={agentHref(name)} line={bot?.task ?? (botName(name) !== name ? name : undefined)} />
                  </li>
                );
              })}
            </ul>
          )}
      </div>
    </Panel>
  );
}

/** Overview tab: the team as a live org row, a slim stat strip, running managers in the one status vocabulary, recent work with faces. */
export function DivisionOverview({ division: d, limits, managers, tabHref }: Props) {
  const mine = managers?.filter((m) => m.agent === d.agent) ?? [];
  const running = mine.filter(isRunning);
  const live = useLiveBots(managers);
  const working = d.roster.filter((n) => live.get(n)?.presence === "working");
  const say = DIV_SAY();
  const stats = overviewStats({ division: d, limits, managers, tabHref, working });
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {(d.scope_missing || d.warning) && (
        <div role="note" className="flex items-start gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{d.scope_missing ? <>{say.scopeNeeded} <a href={tabHref("settings")} className="underline">{say.openSettings}</a></> : d.warning}</span>
        </div>
      )}
      <OrgRow d={d} live={live} tabHref={tabHref} />
      {stats.length > 0 && <StatStrip label={say.glance(d.name)} items={stats} />}
      {managers && !running.length && !working.length && quietSince(mine, Date.now()) && <p className="text-sm text-muted-foreground">{say.noWork(QUIET_DAYS)}</p>}
      {running.length > 0 && (
        <Panel title={say.runningPanel}count={running.length}>
          <ul className="flex flex-col">
            {running.map((m) => (
              <li key={m.id} className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b py-1.5 text-sm last:border-b-0">
                <span className="flex min-w-0 items-center gap-2">
                  <BotIdentity name="manager" manager size="sm" />
                  <a href={hashHref(`/managers/${encodeURIComponent(m.id)}`)} className={`${LINK} min-w-0 truncate font-medium`}>{m.name ?? fmtProject(m.cwd)}</a>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  <StatusPill status={managerStatus(m, Date.now(), m.workers ?? 0)} variant="dot" className="text-xs" /><RelativeTime iso={m.lastEventAt ?? m.createdAt} />
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Activity ids={managers ? mine.map((m) => m.id) : managers} />
      <p role="note" className="flex items-start gap-2 text-[13px] text-muted-foreground"><Info aria-hidden className="mt-0.5 size-4 shrink-0" />{say.takesEffect}</p>
    </div>
  );
}

/** Latest decisions taken by this division's managers (from the newest page of the log), each with the worker's face. */
function Activity({ ids }: { /** This division's manager ids; undefined while loading, null when unknown. */ ids: string[] | null | undefined }) {
  const { data, error } = useApi<DecisionsResponse>(ids?.length ? DECISIONS_PATH : null, { limit: ACTIVITY_SCAN });
  const items = data && ids ? divisionActivity(data.items, ids).slice(0, ACTIVITY_SHOWN) : [];
  const say = DIV_SAY();
  return (
    <Panel title={say.decisions} action={<a href="#/logs?source=decisions" className="text-xs text-muted-foreground hover:text-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{say.allDecisions}</a>}>
      {error ? <p role="alert" className="text-sm text-tone-danger-fg">{say.decisionsFailed(error.message)}</p>
        : ids === null ? <p className="text-sm text-muted-foreground">{say.decisionsLater}</p>
        : ids === undefined || (ids.length > 0 && !data) ? <div role="status" aria-label={say.loadingActivity} className="h-16 rounded-md bg-muted motion-safe:animate-pulse" />
        : items.length === 0 ? <EmptyState size="compact" icon={UI_ICON.check} title={say.noDecisions} line={say.noDecisionsLine} />
        : (
          <ul className="flex flex-col">
            {items.map((r) => {
              const b = DECISION_BADGE[r.decision];
              return (
                <li key={r.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 text-sm last:border-b-0">
                  <BotIdentity name={r.worker} size="sm" />
                  <ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge>
                  <span className="min-w-0 flex-1 truncate" title={r.summary ?? r.reason}>{r.summary ?? r.reason}</span>
                  <span className="text-xs text-muted-foreground"><RelativeTime iso={r.at} /></span>
                </li>
              );
            })}
          </ul>
        )}
    </Panel>
  );
}
