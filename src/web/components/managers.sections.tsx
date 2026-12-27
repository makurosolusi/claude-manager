import { useState } from "react";
import { Activity, ChevronRight, Layers, MessageSquare, Radio, SearchX, SquareTerminal, Users } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { ManagerList, type ManagerListProps } from "@/components/managers.list.tsx";
import { SECTIONS_SAY } from "@/components/managers.page.words.ts";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { filterRows, GROUP_LABEL, isFiltered, NO_FILTERS, optionsOf, SOURCE_LABEL, type Filters, type Source, type StatusGroup, type UnifiedRow } from "@/lib/managers.unified.ts";

type Base = Omit<ManagerListProps, "rows" | "caption">;

const count = (rows: readonly UnifiedRow[], pick: (r: UnifiedRow) => string | null, v: string) => rows.filter((r) => pick(r) === v).length;

/** The four facets of the running list, with live counts. */
function facets(rows: readonly UnifiedRow[], f: Filters, set: (f: Filters) => void): FacetDef[] {
  const opts = (pick: (r: UnifiedRow) => string | null, label: (v: string) => string = (v) => v) =>
    optionsOf(rows, pick).map((v) => ({ value: v, label: label(v), count: count(rows, pick, v) }));
  const t = SECTIONS_SAY();
  return [
    { id: "status", label: t.status, icon: Activity, options: (["working", "attention", "idle"] as StatusGroup[]).map((v) => ({ value: v, label: GROUP_LABEL[v], count: count(rows, (r) => r.group, v) })), selected: f.status, onChange: (v) => set({ ...f, status: v as StatusGroup[] }) },
    { id: "source", label: t.source, icon: Radio, options: (["dashboard", "terminal"] as Source[]).map((v) => ({ value: v, label: SOURCE_LABEL[v], icon: v === "terminal" ? SquareTerminal : MessageSquare, count: count(rows, (r) => r.source, v) })), selected: f.source, onChange: (v) => set({ ...f, source: v as Source[] }) },
    { id: "division", label: t.division, icon: Users, options: opts((r) => r.division), selected: f.division, onChange: (v) => set({ ...f, division: v }) },
    { id: "project", label: t.project, icon: Layers, options: opts((r) => r.name), selected: f.project, onChange: (v) => set({ ...f, project: v }) },
  ];
}

/** "Running now": every live manager, host or terminal, with search and filters. */
export function RunningSection({ rows, onNew, ...p }: Base & { rows: readonly UnifiedRow[]; onNew: () => void }) {
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const shown = filterRows(rows, f);
  const t = SECTIONS_SAY();
  return (
    <section aria-labelledby="running-h" className="flex flex-col gap-3">
      <h2 id="running-h" className="flex items-baseline gap-2 text-base font-semibold"><Activity aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />{t.runningNow}<span className="text-sm font-normal text-muted-foreground tabular-nums">{rows.length}</span></h2>
      {rows.length === 0 ? (
        <EmptyState bot="manager" title={t.nothingRunning} line={t.runningEmpty} action={p.canWrite ? { label: t.newManager, onClick: onNew } : undefined} size="compact" className="rounded-lg bg-card" />
      ) : (
        <>
          <TableToolbar
            search={{ value: f.q, onChange: (q) => setF((x) => ({ ...x, q })), placeholder: t.search, label: t.searchRunning }}
            facets={facets(rows, f, setF)}
            onReset={() => setF(NO_FILTERS)}
            summary={isFiltered(f) ? t.shown(shown.length, rows.length) : undefined}
          />
          {shown.length === 0
            ? <EmptyState icon={SearchX} title={t.noMatch} action={{ label: t.clear, onClick: () => setF(NO_FILTERS) }} size="compact" className="rounded-lg bg-card" />
            : <ManagerList {...p} rows={shown} caption={t.running} />}
        </>
      )}
    </section>
  );
}

/** "Saved managers (not running)": host chat managers that sleep or stopped; collapsed so they never read as active. */
export function SavedSection({ rows, ...p }: Base & { rows: readonly UnifiedRow[] }) {
  if (rows.length === 0) return null;
  const t = SECTIONS_SAY();
  return (
    <details className="group flex flex-col rounded-lg bg-card">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 transition-transform group-open:rotate-90" />
        {t.savedTitle}
        <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
      </summary>
      <div className="flex flex-col gap-2 border-t p-3">
        <p className="text-xs text-muted-foreground">{t.savedNote}</p>
        <ManagerList {...p} rows={rows} caption={t.saved} />
      </div>
    </details>
  );
}
