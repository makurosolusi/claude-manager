import { Fragment, useCallback, useEffect, useState } from "react";
import { CircleHelp, ListChecks, TriangleAlert } from "lucide-react";
import { OVERVIEW_REFRESH_MS } from "../../board/board.types.ts";
import { DataTable, type Column, type Sort } from "@/components/data.table.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { CARD_ICON, cardLabel } from "@/components/work.card.tsx";
import { cn } from "@/lib/cn.ts";
import { WORK_SAY } from "@/components/work.overview.page.words.ts";
import { listRoots } from "@/lib/workspace.client.ts";
import { listManagers, whyOf } from "@/lib/managers.client.ts";
import { fetchNodes, fetchNodeStatus } from "@/lib/nodes.client.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { useHeld } from "@/lib/held.use.ts";
import { mergeOverview, progressOf, stalledFirst, type OverviewRow, type RemoteBoards } from "@/lib/work.overview.ts";


/** Every remote's managers from its status; one that cannot answer, or an older node, has `managers` undefined (its row says "Unknown"). */
async function loadRemotes(): Promise<RemoteBoards[]> {
  const { nodes } = await fetchNodes();
  const lives = await Promise.all(nodes.map((n) => fetchNodeStatus(n.name).catch(() => null)));
  return nodes.map((n, i) => ({ name: n.name, alias: n.alias, label: n.remote?.label ?? null, port: n.remote?.localPort ?? null, tunnelOn: !!n.remote?.tunnelOn, managers: lives[i]?.managers }));
}

/** This machine's rows may outlive a reload (view.tab.allow.ts); other machines' are held between pages only. */
const LOCAL_HELD = "page:work.overview";
const REMOTE_HELD = "page:work.remotes";

/** Held, also across a reload: rows from other machines were there, so their column is reserved until a read says otherwise. */
const SEVERAL_HELD = "ui:work.machines";

/** This machine's and every remote's boards, read on mount and every 60 s while the tab is visible. */
function useOverview() {
  const place = useDashboardPlace(); // other machines are listed from the laptop only
  const local = useHeld<OverviewRow[]>(LOCAL_HELD);
  const remote = useHeld<OverviewRow[]>(REMOTE_HELD, place.local === true);
  const [error, setError] = useState<string | null>(null);
  const several = useHeld<boolean>(SEVERAL_HELD);
  const holdLocal = local.hold, holdRemote = remote.hold, holdSeveral = several.hold;
  const load = useCallback(async () => {
    try {
      // A node list that cannot be read leaves the other machines as they were.
      const [mine, remotes, roots] = await Promise.all([listManagers(), place.local === true ? loadRemotes().catch(() => null) : Promise.resolve(null), listRoots().catch(() => [])]);
      holdLocal(mergeOverview(mine.managers, [], roots));
      if (remotes) {
        const theirs = mergeOverview([], remotes);
        holdRemote(theirs);
        holdSeveral(theirs.length > 0);
      }
      setError(null);
    } catch (e) {
      setError(whyOf(e));
    }
  }, [place.local, holdLocal, holdRemote, holdSeveral]);
  useEffect(() => {
    void load();
    return startVisiblePoll(load, OVERVIEW_REFRESH_MS);
  }, [load]);
  return { rows: stalledFirst([...(local.data ?? []), ...(remote.data ?? [])]), error, loading: !local.data && !error, restored: local.restored, several: !!several.data };
}

/** Long text takes two lines at most, then an ellipsis; the full text is in the title. */
const clamp = (text: string, className?: string) => <span className={cn("line-clamp-2 [overflow-wrap:anywhere]", className)} title={text}>{text}</span>;
const nowrap = (text: string) => <span className="whitespace-nowrap">{text}</span>;
/** A missing value: a muted dash, so the filled cells stand out; screen readers hear why. */
const gapMark = (word: string) => <><span aria-hidden className="text-muted-foreground">–</span><span className="sr-only">{word}</span></>;

/** Every value of a row as the table words it. `unchecked`: from before a reload, so it does not say whether it is stalled now. */
function cellsOf(row: OverviewRow, unchecked = false) {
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
    stalled: unchecked && !row.remote && b ? <span className="whitespace-nowrap text-muted-foreground">{t.unchecked}</span> : b?.stalled ? <ToneBadge tone="danger" icon={TriangleAlert}>{t.stalledBadge}</ToneBadge> : b ? nowrap(t.notStalled) : gap,
    debt: b ? nowrap(String(b.debt)) : gap,
    card: card ? <ToneBadge tone={card.tone} icon={CARD_ICON[b!.card!]}>{card.title}</ToneBadge> : gap,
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
function ManagerCell({ row, machines, unchecked }: { row: OverviewRow; machines: boolean; unchecked: boolean }) {
  const t = WORK_SAY();
  const c = cellsOf(row, unchecked);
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

/** The overview's table: one row per manager, sortable by each column; the machine only shows when some row is on another one, or one was (`several`). */
export function OverviewTable({ rows, unchecked = false, several = false }: { rows: readonly OverviewRow[]; unchecked?: boolean; several?: boolean }) {
  const t = WORK_SAY();
  const [sort, setSort] = useState<Sort>();
  const machines = several || rows.some((r) => r.remote);
  const columns = [
    column("name", t.manager, { primary: true, hideBelow: undefined, cell: (r) => <ManagerCell row={r} machines={machines} unchecked={unchecked} /> }),
    column("project", t.project),
    ...(machines ? [column("machine", t.machine)] : []),
    column("step", t.step, { fill: true }),
    column("done", t.done, { align: "right" }),
    column("stalled", t.stalled, { cell: (r) => cellsOf(r, unchecked).stalled }),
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
  const { rows, error, loading, restored, several } = useOverview();
  const t = WORK_SAY();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={ListChecks} description={t.description} />
      <div className="flex flex-col gap-3">
        {error && <p role="alert" className="text-sm text-tone-danger-fg">{t.loadFailed(error)}</p>}
        {loading && !rows.length && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
        {/* That no manager runs is only known from a fresh read. */}
        {!loading && !error && rows.length === 0 && <p className="text-sm text-muted-foreground">{restored ? t.unchecked : t.none}</p>}
        {rows.length > 0 && <OverviewTable rows={rows} unchecked={restored} several={several} />}
      </div>
    </div>
  );
}
