import { ArrowRight, Info, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { leadHref, leadLine } from "@/components/division.card.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { StatStrip } from "@/components/kpi.card.tsx";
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

/** Shown on every division: when an edit reaches the managers. */
export const TAKES_EFFECT_NOTE = "Changes to the team and settings apply to managers started after you save. A running manager keeps the team it started with until it restarts.";

/** The Agents stat's hint: over the recommended size, near the hard limit, or nothing (the limit alone is not news). */
export function rosterNote(n: number, limits: { warn: number; max: number }): string | undefined {
  if (n > limits.warn) return `Over the ${limits.warn} we recommend`;
  return n >= Math.ceil(limits.max * LIMIT_NEAR) ? `Up to ${limits.max} per division` : undefined;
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
  return (
    <Panel title="Team" count={d.roster.length} action={<a href={tabHref("team")} className="text-xs text-muted-foreground hover:text-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Manage team</a>}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
        <div className="flex shrink-0 items-center gap-3">
          <BotIdentity name="manager" manager size="lg" presence={live.get(d.agent)?.presence ?? "offline"} line={leadLine(d, live)} href={leadHref(d)} />
          <ArrowRight aria-hidden className="size-4 text-muted-foreground max-lg:rotate-90" />
        </div>
        {d.roster.length === 0
          ? <EmptyState size="compact" bot="manager" title="Nobody on this team yet" line="Add agents so the manager has someone to hand work to." action={{ label: "Add agents", href: tabHref("team") }} />
          : (
            <ul aria-label={`${d.name} team`} className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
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
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {(d.scope_missing || d.warning) && (
        <div role="note" className="flex items-start gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{d.scope_missing ? <>Red-team agents get no work until you write an approved scope. <a href={tabHref("settings")} className="underline">Open settings</a></> : d.warning}</span>
        </div>
      )}
      <OrgRow d={d} live={live} tabHref={tabHref} />
      <StatStrip label={`${d.name} at a glance`} items={[
        { label: "Agents", icon: NAV_ICON.roles, value: d.roster.length, hint: rosterNote(d.roster.length, limits), href: tabHref("team"), tone: d.roster.length > limits.warn ? "warning" : undefined },
        { label: "Working now", icon: NAV_ICON.agents, value: working.length, tone: working.length ? "info" : undefined, hint: working.length ? working.map((n) => botName(n)).join(", ") : undefined },
        { label: "Managers running", icon: NAV_ICON.managers, value: managers === null ? "—" : managers === undefined ? "…" : running.length, hint: managers === null ? "Managers can't be read" : undefined },
        { label: "Projects using it", icon: UI_ICON.project, value: d.projects.length, href: tabHref("projects") },
      ]} />
      {running.length > 0 && (
        <Panel title="Running managers" count={running.length}>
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
      <p role="note" className="flex items-start gap-2 text-[13px] text-muted-foreground"><Info aria-hidden className="mt-0.5 size-4 shrink-0" />{TAKES_EFFECT_NOTE}</p>
    </div>
  );
}

/** Latest decisions taken by this division's managers (from the newest page of the log), each with the worker's face. */
function Activity({ ids }: { /** This division's manager ids; undefined while loading, null when unknown. */ ids: string[] | null | undefined }) {
  const { data, error } = useApi<DecisionsResponse>(ids?.length ? DECISIONS_PATH : null, { limit: ACTIVITY_SCAN });
  const items = data && ids ? divisionActivity(data.items, ids).slice(0, ACTIVITY_SHOWN) : [];
  return (
    <Panel title="Recent decisions" action={<a href="#/logs?source=decisions" className="text-xs text-muted-foreground hover:text-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">All decisions</a>}>
      {error ? <p role="alert" className="text-sm text-tone-danger-fg">Could not load decisions: {error.message}</p>
        : ids === null ? <p className="text-sm text-muted-foreground">Shows once managers can be read again.</p>
        : ids === undefined || (ids.length > 0 && !data) ? <div role="status" aria-label="Loading activity" className="h-16 rounded-md bg-muted motion-safe:animate-pulse" />
        : items.length === 0 ? <EmptyState size="compact" icon={UI_ICON.check} title="No decisions yet" line="When this team's manager allows or blocks a worker's action, it shows here." />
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
