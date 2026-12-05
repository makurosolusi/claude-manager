import { useState } from "react";
import { ArrowDownUp, Plus, Search, SearchX } from "lucide-react";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { DataTable } from "@/components/data.table.tsx";
import { DivisionCard, divisionColumns, divisionHref, type DivisionRow } from "@/components/division.card.tsx";
import { LayoutToggle, type MenuItem } from "@/components/division.controls.tsx";
import { DivisionCreate } from "@/components/division.create.tsx";
import { DivisionDeleteDialog } from "@/components/division.delete.tsx";
import { DivisionPeek } from "@/components/division.peek.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { StartManagerDialog } from "@/components/division.start.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useNotice, useWriteMode } from "@/lib/agent.write.ts";
import { useLiveBots } from "@/lib/agents.live.ts";
import { useApi } from "@/lib/api.client.ts";
import { divisionFailure, duplicateDivision } from "@/lib/divisions.client.ts";
import { deleteWithText } from "@/lib/market.packs.ts";
import { DIVISION_SORTS, filterDivisions, lastActiveByAgent, sortDivisions, type DivisionSortKey } from "@/lib/divisions.list.ts";
import { managerRows, runningFor } from "@/lib/divisions.view.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useLayoutPref } from "@/lib/use.layout.pref.ts";

export const DIVISIONS_PATH = "/divisions";
const EMPTY = "No divisions yet. Split your team so each manager only uses the agents it needs.";
/** Card grid: one column on phones, 300 px cards above. */
const GRID = "grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))]";

/** Divisions: search, sort and Grid (default) or List of every team of agents (Default first); each opens its page or acts from its ⋯ menu. */
export function DivisionsPage({ dataVersion }: Pick<PageProps, "dataVersion">) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const write = useWriteMode();
  const { data, error, loading } = useApi<DivisionsResponse>("/api/divisions", {}, dataVersion + retry);
  const managers = useApi<ManagersList>("/api/managers", {}, dataVersion + retry);
  const [notice, setNotice] = useNotice(DIVISIONS_PATH, DIVISIONS_PATH);
  const [creating, setCreating] = useState(false);
  const [layout, setLayout] = useLayoutPref("divisions");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<DivisionSortKey>("name");
  const [starting, setStarting] = useState<DivisionView | null>(null);
  const [deleting, setDeleting] = useState<DivisionView | null>(null);
  const [peek, setPeek] = useState<DivisionView | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = managerRows(managers);
  const active = lastActiveByAgent(rows ?? []);
  const live = useLiveBots(rows);
  const newButton = <Button onClick={() => setCreating(true)}><Plus aria-hidden />New division</Button>;

  const act = async (work: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      const r = await work();
      // A work function may answer the sentence to show (the pack removal lists who was fired and kept).
      if (ok) setNotice({ tone: "success", text: typeof r === "string" ? r : ok });
    } catch (err) {
      setNotice({ tone: "danger", text: divisionFailure(err).text });
    } finally {
      setBusy(false);
      reload();
    }
  };
  const remove = async (fireHired: boolean) => {
    const d = deleting!;
    await act(() => deleteWithText(d, fireHired, data!.etag).then((r) => r.text), `${d.name} deleted.`);
    setDeleting(null);
  };
  const menuOf = (d: DivisionView): MenuItem[] => [
    { id: "open", label: "Open", href: divisionHref(d.id) },
    { id: "peek", label: "Peek", onSelect: () => setPeek(d) },
    { id: "start", label: "Start manager", onSelect: () => setStarting(d) },
    ...(write === true ? [{ id: "duplicate", label: "Duplicate", disabled: busy, onSelect: () => void act(() => duplicateDivision(d, data!)) }] : []),
    ...(write === true && !d.implicit ? [{ id: "delete", label: "Delete…", destructive: true, disabled: busy, onSelect: () => setDeleting(d) }] : []),
  ];
  const shown = data ? sortDivisions(filterDivisions(data.items, q), sort, active) : [];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Divisions" icon={NAV_ICON.divisions}
        description="Teams of agents. Each division has its own manager, who only hands work to its team."
        actions={write === true ? newButton : write === false ? <ReadOnlyBadge /> : undefined}
      />
      <AgentNotice notice={notice} onClose={() => setNotice(null)} toast />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search divisions" placeholder="Search name or purpose…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
        <ChoiceMenu label="Sort" showLabel icon={ArrowDownUp} value={sort} options={DIVISION_SORTS.map((o) => ({ value: o.id, label: o.label }))} onChange={setSort} />
        <LayoutToggle value={layout} onChange={setLayout} />
      </div>
      {loading && !data && (
        <div role="status" aria-busy aria-label="Loading divisions" className={GRID}>
          {[0, 1, 2].map((i) => <div key={i} className="h-40 rounded-lg border bg-muted/50 motion-safe:animate-pulse" />)}
        </div>
      )}
      {error && !data && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-tone-danger-border bg-tone-danger-bg p-4 text-sm text-tone-danger-fg">Could not load divisions: {error.message}<Button size="sm" variant="outline" onClick={reload}>Try again</Button></div>
      )}
      {data && (
        <>
          {shown.length === 0 ? (
            <EmptyState icon={SearchX} title={`No division matches “${q}”`} line="Try another word from a name or purpose." action={{ label: "Clear search", onClick: () => setQ("") }} />
          ) : layout === "grid" ? (
            <ul aria-label="Divisions" className={GRID}>
              {shown.map((d) => <li key={d.id} className="min-w-0"><DivisionCard division={d} limits={data.limits} running={rows ? runningFor(rows, d.agent) : undefined} menu={menuOf(d)} live={live} active={active.get(d.agent) ?? null} onPeek={() => setPeek(d)} /></li>)}
            </ul>
          ) : (
            <div className="rounded-lg border bg-card [--table-bg:var(--card)]">
              <DataTable<DivisionRow>
                label="Divisions" columns={divisionColumns} rowKey={(r) => r.d.id} rowHref={(r) => divisionHref(r.d.id)}
                rows={shown.map((d) => ({ d, running: rows ? runningFor(rows, d.agent) : undefined, active: active.get(d.agent) ?? null, menu: menuOf(d), live }))}
              />
            </div>
          )}
          {data.items.length === 1 && !q && (
            <EmptyState bot="manager" title="Only the Default team so far" line={EMPTY} action={write === true ? { label: "New division", onClick: () => setCreating(true) } : undefined} />
          )}
          {write === true && <DivisionCreate open={creating} data={data} onClose={() => setCreating(false)} onReload={reload} />}
        </>
      )}
      {starting && <StartManagerDialog agent={starting.agent} divisionName={starting.name} projects={starting.projects} open onClose={() => setStarting(null)} />}
      <DivisionPeek division={peek} live={live} onClose={() => setPeek(null)} onStart={(d) => { setPeek(null); setStarting(d); }} />
      <DivisionDeleteDialog name={deleting?.name ?? ""} fromPack={!!deleting?.pack} open={!!deleting} busy={busy} onCancel={() => setDeleting(null)} onConfirm={(fire) => void remove(fire)} />
    </div>
  );
}
