import { useCallback, useEffect, useState } from "react";
import { ListChecks } from "lucide-react";
import { OVERVIEW_REFRESH_MS } from "../../board/board.types.ts";
import { VIEW_TABS, ViewSwitch } from "@/components/managers.switch.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cardLabel } from "@/components/work.card.tsx";
import { WORK_SAY } from "@/components/work.overview.page.words.ts";
import { listRoots } from "@/lib/workspace.client.ts";
import { listManagers, whyOf } from "@/lib/managers.client.ts";
import { fetchNodes, fetchNodeStatus } from "@/lib/nodes.client.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { mergeOverview, NO_BOARD, progressOf, type OverviewRow, type RemoteBoards } from "@/lib/work.overview.ts";


/** Every remote's managers from its status; one that cannot answer, or an older node, has `managers` undefined (its row says "—"). */
async function loadRemotes(): Promise<RemoteBoards[]> {
  const { nodes } = await fetchNodes();
  const lives = await Promise.all(nodes.map((n) => fetchNodeStatus(n.name).catch(() => null)));
  return nodes.map((n, i) => ({ name: n.name, alias: n.alias, label: n.remote?.label ?? null, port: n.remote?.localPort ?? null, tunnelOn: !!n.remote?.tunnelOn, managers: lives[i]?.managers }));
}

/** This machine's and every remote's boards, read on mount and every 60 s while the tab is visible. */
function useOverview() {
  const place = useDashboardPlace(); // other machines are listed from the laptop only
  const [state, setState] = useState<{ rows: OverviewRow[]; error: string | null; loading: boolean }>({ rows: [], error: null, loading: true });
  const load = useCallback(async () => {
    try {
      const [local, remotes, roots] = await Promise.all([listManagers(), place.local === true ? loadRemotes().catch(() => [] as RemoteBoards[]) : Promise.resolve([] as RemoteBoards[]), listRoots().catch(() => [])]);
      setState({ rows: mergeOverview(local.managers, remotes, roots), error: null, loading: false });
    } catch (e) {
      setState((s) => ({ ...s, error: whyOf(e), loading: false }));
    }
  }, [place.local]);
  useEffect(() => {
    void load();
    return startVisiblePoll(load, OVERVIEW_REFRESH_MS);
  }, [load]);
  return state;
}

const Cell = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => <td className={`px-3 py-2 align-top ${className}`}>{children}</td>;

/** One overview row: machine, manager, current step, n/m, red "stalled", debt and the closing card. */
export function OverviewTableRow({ row }: { row: OverviewRow }) {
  const b = row.board;
  const card = b?.card ? cardLabel(b.card, b.debt, 0) : null;
  return (
    <tr className="border-t">
      <Cell>{row.remote ? row.machine : WORK_SAY().thisMachine}</Cell>
      <Cell className="font-medium">{row.href ? <a href={row.href} className="underline-offset-4 hover:underline">{row.name}</a> : row.name}</Cell>
      <Cell className="max-w-64 truncate">{b?.step ?? NO_BOARD}</Cell>
      <Cell className="tabular-nums">{progressOf(b)}</Cell>
      <Cell>{b?.stalled ? <ToneBadge tone="danger">{WORK_SAY().stalledBadge}</ToneBadge> : NO_BOARD}</Cell>
      <Cell className="tabular-nums">{b ? b.debt : NO_BOARD}</Cell>
      <Cell>{card ? <ToneBadge tone={card.tone}>{card.title}</ToneBadge> : NO_BOARD}</Cell>
    </tr>
  );
}

/** The overview's table: one row per manager under the column names. */
export function OverviewTable({ rows }: { rows: readonly OverviewRow[] }) {
  const t = WORK_SAY();
  const Head = ({ children }: { children: React.ReactNode }) => <th scope="col" className="px-3 py-2 font-medium">{children}</th>;
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <Head>{t.machine}</Head><Head>{t.manager}</Head><Head>{t.step}</Head><Head>{t.done}</Head><Head>{t.stalled}</Head>
            <Head><Tooltip content={t.debtHelp}><span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-4 focus-ring">{t.debt}</span></Tooltip></Head>
            <Head>{t.card}</Head>
          </tr>
        </thead>
        <tbody>{rows.map((r) => <OverviewTableRow key={r.key} row={r} />)}</tbody>
      </table>
    </div>
  );
}

/** `#/managers/work`: what every manager on every machine is doing, in one table. */
export function WorkOverviewPage() {
  const { rows, error, loading } = useOverview();
  const t = WORK_SAY();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={ListChecks} description={t.description} tabs={<ViewSwitch active="work" />} />
      <div id={`${VIEW_TABS}-panel-work`} role="tabpanel" aria-labelledby={`${VIEW_TABS}-tab-work`} className="flex flex-col gap-3">
        {error && <p role="alert" className="text-sm text-tone-danger-fg">{t.loadFailed(error)}</p>}
        {loading && !rows.length && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
        {!loading && !error && rows.length === 0 && <p className="text-sm text-muted-foreground">{t.none}</p>}
        {rows.length > 0 && <OverviewTable rows={rows} />}
      </div>
    </div>
  );
}
