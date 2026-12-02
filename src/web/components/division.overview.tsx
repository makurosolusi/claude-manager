import { Info, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { KpiCard } from "@/components/kpi.card.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { useApi } from "@/lib/api.client.ts";
import { DECISION_BADGE, DECISIONS_PATH, type DecisionsResponse } from "@/lib/decisions.client.ts";
import { divisionActivity } from "@/lib/divisions.list.ts";
import { isRunning } from "@/lib/divisions.view.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON, UI_ICON } from "@/lib/icon.map.ts";

/** Decisions read to find this division's recent ones (the log's own page cap). */
const ACTIVITY_SCAN = 200;
const ACTIVITY_SHOWN = 5;
const LINK = "rounded-sm underline-offset-4 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** Shown on every division: when an edit reaches the managers. */
export const TAKES_EFFECT_NOTE = "Changes to the team and settings apply to managers started after you save. A running manager keeps the team it started with until it restarts.";

interface Props {
  division: DivisionView;
  limits: { warn: number; max: number };
  /** All managers; undefined while loading, null when the list could not be read. */
  managers: ManagerRow[] | null | undefined;
  /** Link to another tab of this page. */
  tabHref: (tab: string) => string;
}

/** Overview tab: stat cards (agents, running managers with links, projects), warnings, recent decisions and when changes take effect. */
export function DivisionOverview({ division: d, limits, managers, tabHref }: Props) {
  const mine = managers?.filter((m) => m.agent === d.agent) ?? [];
  const running = mine.filter(isRunning);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {(d.scope_missing || d.warning) && (
        <div role="note" className="flex items-start gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{d.scope_missing ? <>Red-team agents get no work until you write an approved scope. <a href={tabHref("settings")} className="underline">Open settings</a></> : d.warning}</span>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiCard label="Agents" icon={NAV_ICON.roles} value={<a href={tabHref("team")} className={LINK}>{d.roster.length}</a>}
          hint={d.roster.length > limits.warn ? `Over the ${limits.warn} we recommend` : `Up to ${limits.max} per division`} />
        <KpiCard label="Managers running" icon={NAV_ICON.managers} value={managers === null ? "—" : managers === undefined ? "…" : running.length}
          hint={managers === null ? "Managers can't be read: the host is down or failed" : running.length ? undefined : "Start one with Start manager"} />
        <KpiCard label="Projects using it" icon={UI_ICON.project} value={<a href={tabHref("projects")} className={LINK}>{d.projects.length}</a>}
          hint={d.projects.length ? "Plain claude there opens this manager" : "No project defaults to it yet"} />
      </div>
      {running.length > 0 && (
        <Panel title="Running managers" count={running.length}>
          <ul className="flex flex-col">
            {running.map((m) => (
              <li key={m.id} className="flex min-h-11 items-center justify-between gap-3 border-b py-1.5 text-sm last:border-b-0">
                <a href={hashHref(`/managers/${encodeURIComponent(m.id)}`)} className={`${LINK} min-w-0 truncate font-medium`}>{m.name ?? fmtProject(m.cwd)}</a>
                <span className="shrink-0 text-xs text-muted-foreground">{m.status.replace("_", " ")} · <RelativeTime iso={m.lastEventAt ?? m.createdAt} /></span>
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

/** Latest decisions taken by this division's managers (from the newest page of the log). */
function Activity({ ids }: { /** This division's manager ids; undefined while loading, null when unknown. */ ids: string[] | null | undefined }) {
  const { data, error } = useApi<DecisionsResponse>(ids?.length ? DECISIONS_PATH : null, { limit: ACTIVITY_SCAN });
  const items = data && ids ? divisionActivity(data.items, ids).slice(0, ACTIVITY_SHOWN) : [];
  return (
    <Panel title="Recent activity" action={<a href="#/logs?source=decisions" className="text-xs text-muted-foreground hover:text-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">All decisions</a>}>
      {error ? <p role="alert" className="text-sm text-tone-danger-fg">Could not load decisions: {error.message}</p>
        : ids === null ? <p className="text-sm text-muted-foreground">Shows once managers can be read again.</p>
        : ids === undefined || (ids.length > 0 && !data) ? <div role="status" aria-label="Loading activity" className="h-16 rounded-md bg-muted motion-safe:animate-pulse" />
        : items.length === 0 ? <p className="text-sm text-muted-foreground">No decisions by this division's managers yet.</p>
        : (
          <ul className="flex flex-col">
            {items.map((r) => {
              const b = DECISION_BADGE[r.decision];
              return (
                <li key={r.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 text-sm last:border-b-0">
                  <ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge>
                  <span className="min-w-0 flex-1 truncate" title={r.summary ?? r.reason}>{r.summary ?? r.reason}</span>
                  <span className="text-xs text-muted-foreground">{r.worker} · <RelativeTime iso={r.at} /></span>
                </li>
              );
            })}
          </ul>
        )}
    </Panel>
  );
}
