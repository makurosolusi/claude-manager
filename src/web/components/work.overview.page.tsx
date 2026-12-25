import { Fragment, useCallback, useEffect, useState } from "react";
import { CircleHelp, ListChecks } from "lucide-react";
import { OVERVIEW_REFRESH_MS } from "../../board/board.types.ts";
import { VIEW_TABS, ViewSwitch } from "@/components/managers.switch.tsx";
import { DataTable, type Column, type Sort } from "@/components/data.table.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cardLabel } from "@/components/work.card.tsx";
import { cn } from "@/lib/cn.ts";
import { WORK_SAY } from "@/components/work.overview.page.words.ts";
import { listRoots } from "@/lib/workspace.client.ts";
import { listManagers, whyOf } from "@/lib/managers.client.ts";
import { fetchNodes, fetchNodeStatus } from "@/lib/nodes.client.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { mergeOverview, progressOf,type OverviewRow, type RemoteBoards } from "@/lib/work.overview.ts";


/** Every remote's managers from its status; one that cannot answer, or an older node, has `managers` undefined (its row says "Unknown"). */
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

/** Long text takes two lines at most, then an ellipsis; the full text is in the title. */
const clamp = (text: string, className?: string) => <span className={cn("line-clamp-2 [overflow-wrap:anywhere]", className)} title={text}>{text}</span>;
const nowrap = (text: string) => <span className="whitespace-nowrap">{text}</span>;
/** A missing value: a muted dash, so the filled cells stand out; screen readers hear why. */
const gapMark = (word: string) => <><span aria-hidden className="text-muted-foreground">–</span><span className="sr-only">{word}</span></>;

/** Every value of a row as the table words it. */
function cellsOf(row: OverviewRow) {
  const t = WORK_SAY();
  const b = row.board;
  const gap = gapMark(b ? t.empty : t.unknown);
  const card = b?.card ? cardLabel(b.card, b.debt, 0) : null;
  const done = progressOf(b);
  return {
    machine: nowrap(row.remote ? row.machine : t.thisMachine),
    name: clamp(row.name || t.unknown),
    project: row.project ? clamp(row.project, "lg:min-w-34") : gapMark(t.unknown),
    step: b?.step ? clamp(b.step) : gap,
    done: done ? nowrap(done) : gap,
    stalled: b?.stalled ? <ToneBadge tone="danger">{t.stalledBadge}</ToneBadge> : b ? nowrap(t.notStalled) : gap,
    debt: b ? nowrap(String(b.debt)) : gap,
    card: card ? <ToneBadge tone={card.tone}>{card.title}</ToneBadge> : gap,
  };
}

type Key = "machine" | "name" | "project" | "step" | "done" | "stalled" | "debt" | "card";

/** What a column sorts by; a missing number goes below zero. */
function sortValue(row: OverviewRow, key: Key): string | number {
  const b = row.board;
  if (key === "done") return b && b.total > 0 ? b.done / b.total : -1;
  if (key === "stalled") return b ? Number(b.stalled) : -1;
  if (key === "debt") return b ? b.debt : -1;
  if (key === "step") return b?.step ?? "";
  if (key === "card") return b?.card ? cardLabel(b.card, b.debt, 0).title : "";
  return key === "machine" && !row.remote ? WORK_SAY().thisMachine : row[key];
}

export function sortOverview(rows: readonly OverviewRow[], sort: Sort | undefined): OverviewRow[] {
  if (!sort) return [...rows]; // stalled first, as merged
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key as Key), y = sortValue(b, sort.key as Key);
    return sign * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }));
  });
}

/** The manager cell; below `lg` the other columns are stacked under the name, so nothing is cut off. */
function ManagerCell({ row, machines }: { row: OverviewRow; machines: boolean }) {
  const t = WORK_SAY();
  const c = cellsOf(row);
  const lines = [...(machines ? [[t.machine, c.machine] as const] : []), [t.project, c.project], [t.step, c.step], [t.done, c.done], [t.stalled, c.stalled], [t.debt, c.debt], [t.card, c.card]] as const;
  return (
    <div className="py-2 lg:min-w-44">
      <div className="font-medium">{row.href ? <a href={row.href} className="focus-ring inline-flex items-center underline-offset-4 hover:underline max-lg:min-h-11">{c.name}</a> : c.name}</div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs lg:hidden">
        {lines.map(([label, value]) => (
          <Fragment key={label}><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></Fragment>
        ))}
      </dl>
    </div>
  );
}

const column = (id: Key, header: Column<OverviewRow>["header"], over: Partial<Column<OverviewRow>> = {}): Column<OverviewRow> =>
  ({ id, header, sortKey: id, hideBelow: "lg", cell: (r) => cellsOf(r)[id], ...over });

/** What the Debt column counts, behind a button so keyboard and touch reach it too (a sort header can't hold one). */
function DebtHelp() {
  const t = WORK_SAY();
  return (
    <Popover label={t.debtAsk} align="end" trigger={(p) => (
      <Button {...p} type="button" size="xs" variant="ghost" className="self-end max-sm:min-h-11"><CircleHelp aria-hidden />{t.debtAsk}</Button>
    )}>
      <p className="max-w-72 p-3 text-sm">{t.debtHelp}</p>
    </Popover>
  );
}

/** The overview's table: one row per manager, sortable by each column; the machine only shows when some row is on another one. */
export function OverviewTable({ rows }: { rows: readonly OverviewRow[] }) {
  const t = WORK_SAY();
  const [sort, setSort] = useState<Sort>();
  const machines = rows.some((r) => r.remote);
  const columns = [
    column("name", t.manager, { primary: true, hideBelow: undefined, cell: (r) => <ManagerCell row={r} machines={machines} /> }),
    column("project", t.project),
    ...(machines ? [column("machine", t.machine)] : []),
    column("step", t.step, { fill: true }),
    column("done", t.done, { align: "right" }),
    column("stalled", t.stalled),
    column("debt", t.debt, { align: "right" }),
    column("card", t.card),
  ];
  return (
    <div className="flex flex-col gap-1">
      <DebtHelp />
      <DataTable label={t.title} rows={sortOverview(rows, sort)} columns={columns} rowKey={(r) => r.key} sort={sort} onSort={setSort} density="comfortable" />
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
