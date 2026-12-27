import { useMemo, useState } from "react";
import type { PageProps } from "@/lib/page.props.ts";
import { Radio } from "lucide-react";
import type { LiveSession } from "../../server/dashboard.types.ts";
import { FAMILIES, SESSION_STATUSES, SESSION_STATUS_MIN } from "../../server/dashboard.types.ts";
import { ClientTable, type ClientGrouping } from "@/components/client.table.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { liveColumns, liveHideable } from "@/components/live.columns.tsx";
import { LIVE_SAY } from "@/components/live.page.words.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { ContinueCell, LiveOutside, useOutside } from "@/components/live.outside.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import type { Column } from "@/components/data.table.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useApi } from "@/lib/api.client.ts";
import { ProjectName } from "@/components/name.mark.tsx";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { liveLine } from "@/lib/session.sentence.ts";
import { fmtInt, fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { FAMILY_ICON, LEVEL_ICON, NAV_ICON, STATUS_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { GROUP_LEVEL, GROUP_PROJECT, LIVE_PATH, LIVE_SPEC, levelLabel, levelOf, liveTableOptions } from "@/lib/live.table.ts";
import { FAMILY_LABEL } from "@/lib/model.tier.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { STATUS_TONE, LEVEL_TONE, sessionStatus } from "@/lib/status.level.ts";
import type { Presence } from "@/lib/bot.persona.ts";
import { runClientTable } from "@/lib/table.client.ts";
import { NO_GROUP, type TableState } from "@/lib/table.query.ts";
import { facetOptions, useTableView } from "@/lib/use.table.view.ts";
import type { ContextLevel } from "@/lib/context.level.ts";

/** A session's status colour in the one vocabulary the Managers pages use (idle is calm, never amber); the words stay the facet's (Live, Idle, Ended). */
const PRESENCE_OF: Record<(typeof SESSION_STATUSES)[number], Presence> = { live: "working", idle: "idle", ended: "offline" };
const LEVELS: ContextLevel[] = ["ok", "warn", "danger"];
const LEVEL_ORDER = Object.fromEntries(LEVELS.map((l, i) => [l, i]));

/** Grouping of the table: by context level when `byLevel`, else by project. */
function liveGrouping(byLevel: boolean): ClientGrouping<LiveSession> {
  const t = LIVE_SAY();
  return {
    options: [{ value: NO_GROUP, label: t.noGrouping }, { value: GROUP_PROJECT, label: t.project }, { value: GROUP_LEVEL, label: t.contextLevel }],
    // Groups follow the active grouping; the table only calls these when one is selected.
    of: (s) => {
      if (!byLevel) return { key: s.project_cwd ?? "", label: <ProjectName name={fmtProject(s.project_cwd)} className="font-mono text-xs" /> };
      const level = levelOf(s);
      const Icon = LEVEL_ICON[level];
      return { key: `${LEVEL_ORDER[level]}-${level}`, label: <span className="inline-flex items-center gap-2"><Icon aria-hidden className="size-4" />{t.levelContext(levelLabel(level))}</span> };
    },
    totals: (rows) => ({ cost: <CostCell usd={rows.reduce((a, r) => a + r.cost_usd, 0)} /> }),
  };
}

/** Read, no session at all and nothing typed or picked: a toolbar and table header would stand over nothing. */
export const nothingToList = (data: readonly LiveSession[] | undefined, error: Error | undefined, state: Pick<TableState, "q" | "filters">) =>
  data?.length === 0 && !error && state.q === "" && Object.values(state.filters).every((v) => !v.length);

/** Active sessions (last 15 minutes) as a table: status, context meter and cost; refreshes only with the shell's `dataVersion`. */
export function LivePage({ dataVersion, params }: Omit<PageProps, "since">) {
  const [retry, setRetry] = useState(0);
  const t = LIVE_SAY();
  const view = useTableView({ id: "live", path: LIVE_PATH, params, spec: LIVE_SPEC, hideable: liveHideable() });
  const { data, error, loading } = useApi<LiveSession[]>("/api/live", {}, dataVersion + retry);
  const now = useNow(NOW_TICK_MS);
  const { state } = view;

  const opts = useMemo(() => liveTableOptions(now), [now]);
  const result = useMemo(() => (data ? runClientTable(data, state, opts) : undefined), [data, opts, JSON.stringify(state)]);
  const outside = useOutside(dataVersion + retry);
  const hasOutside = outside.rows.length > 0;
  // The list the whole app already polls: no read per row.
  const managers = useManagerRows();
  const hidePaths = usePrivacy();
  const lines = useMemo(() => new Map((data ?? []).map((s) => [s.id, liveLine(s, managers?.find((m) => m.id === s.id), outside.byId.get(s.id), now, hidePaths)])), [data, managers, outside.rows, now, hidePaths]);
  const columns = useMemo<Column<LiveSession>[]>(() => [
    ...liveColumns(now, view.hidden, (s) => lines.get(s.id)?.text).map((c) => (c.id === "status" ? { ...c, cell: (s: LiveSession) => { const st = sessionStatus(s.last_ts, now); return <StatusPill status={PRESENCE_OF[st]} pending={t.status[st]} variant="dot" />; } } : c)),
    ...(hasOutside ? [{ id: "continue", header: <span className="sr-only">{t.actions}</span>, cell: (s: LiveSession) => <ContinueCell id={s.id} outside={outside} primary={lines.get(s.id)?.primary} />, align: "right" as const, hideable: false, hideBelow: "sm" as const, width: "w-48" }] : []),
  ], [t, now, hasOutside, outside.cont.busyId, outside.canWrite, outside.rows, view.hidden, lines]);
  const tableIds = useMemo(() => new Set((data ?? []).map((s) => s.id)), [data]);
  const set = (id: string) => (next: string[]) => view.go({ filters: { ...state.filters, [id]: next } });

  const facets = [
    { id: "status", label: t.statusLabel, icon: STATUS_ICON.live, options: facetOptions(SESSION_STATUSES.map((v) => ({ value: v, label: t.status[v], icon: STATUS_ICON[v], tone: STATUS_TONE[v] })), result?.counts.status), selected: state.filters.status ?? [], onChange: set("status") },
    { id: "level", label: t.context, icon: LEVEL_ICON.ok, options: facetOptions(LEVELS.map((v) => ({ value: v, label: t.level[v], icon: LEVEL_ICON[v], tone: LEVEL_TONE[v] })), result?.counts.level), selected: state.filters.level ?? [], onChange: set("level") },
    { id: "family", label: t.model, icon: UI_ICON.model, options: facetOptions(FAMILIES.map((v) => ({ value: v, label: FAMILY_LABEL[v], icon: FAMILY_ICON[v] })), result?.counts.family), selected: state.filters.family ?? [], onChange: set("family") },
  ];
  const n = data?.length ?? 0;
  const empty = <EmptyState icon={Radio} title={t.emptyTitle} line={t.emptyLine(SESSION_STATUS_MIN.idle)} size="compact" />;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={NAV_ICON.live} description={t.description(SESSION_STATUS_MIN.idle)} />
      <div className="flex flex-col gap-4">
        {nothingToList(data, error, state) ? empty : (
          <ClientTable
            label={t.title}
            noun={t.noun}
            empty={empty}
            view={view}
            columns={columns}
            facets={facets}
            searchPlaceholder={t.search}
            grouping={liveGrouping(state.group === GROUP_LEVEL)}
            result={result}
            summary={error ? undefined : t.active(fmtInt(n), n === 1)}
            hideSinglePageCount
            rowKey={(s) => s.id}
            rowHref={(s) => hashHref(`/sessions/${encodeURIComponent(s.id)}`)}
            loading={loading}
            error={error && new Error(t.loadFailed(error.message))}
            onRetry={() => setRetry((x) => x + 1)}
          />
        )}
        <LiveOutside outside={outside} tableIds={tableIds} />
      </div>
    </div>
  );
}
