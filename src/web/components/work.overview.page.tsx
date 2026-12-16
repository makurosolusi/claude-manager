import { useCallback, useEffect, useMemo, useState } from "react";
import { ListChecks } from "lucide-react";
import { OVERVIEW_REFRESH_MS } from "../../board/board.types.ts";
import { VIEW_TABS, ViewSwitch } from "@/components/managers.switch.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cardLabel } from "@/components/work.card.tsx";
import { listRoots } from "@/lib/workspace.client.ts";
import { listManagers, whyOf } from "@/lib/managers.client.ts";
import { fetchNodes, fetchNodeStatus } from "@/lib/nodes.client.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { mergeOverview, NO_BOARD, progressOf, type OverviewRow, type RemoteBoards } from "@/lib/work.overview.ts";


/** What the Debt column counts, in the header's tooltip. */
export const DEBT_HELP = "Work left open: reports nobody checked, work not pushed or released, skipped checks, TODOs left and questions waiting on you.";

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
      <Cell>{row.machine}</Cell>
      <Cell className="font-medium">{row.href ? <a href={row.href} className="underline-offset-4 hover:underline">{row.name}</a> : row.name}</Cell>
      <Cell className="max-w-64 truncate">{b?.step ?? NO_BOARD}</Cell>
      <Cell className="tabular-nums">{progressOf(b)}</Cell>
      <Cell>{b?.stalled ? <ToneBadge tone="danger">stalled</ToneBadge> : NO_BOARD}</Cell>
      <Cell className="tabular-nums">{b ? b.debt : NO_BOARD}</Cell>
      <Cell>{card ? <ToneBadge tone={card.tone}>{card.title}</ToneBadge> : NO_BOARD}</Cell>
    </tr>
  );
}

/** `#/managers/work`: what every manager on every machine is doing, in one table. */
export function WorkOverviewPage() {
  const { rows, error, loading } = useOverview();
  const body = useMemo(() => rows.map((r) => <OverviewTableRow key={r.key} row={r} />), [rows]);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Work overview" icon={ListChecks} description="What each manager is doing now, on this machine and on your remotes." tabs={<ViewSwitch active="work" />} />
      <div id={`${VIEW_TABS}-panel-work`} role="tabpanel" aria-labelledby={`${VIEW_TABS}-tab-work`} className="flex flex-col gap-3">
        {error && <p role="alert" className="text-sm text-tone-danger-fg">Could not read the managers: {error}</p>}
        {loading && !rows.length && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
        {!loading && !error && rows.length === 0 && <p className="text-sm text-muted-foreground">No managers are running.</p>}
        {rows.length > 0 && (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground"><tr>{["Machine", "Manager", "Step", "Done", "Stalled", "Debt", "Card"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h === "Debt" ? <Tooltip content={DEBT_HELP}><span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-4 focus-ring">Debt</span></Tooltip> : h}</th>)}</tr></thead>
              <tbody>{body}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
