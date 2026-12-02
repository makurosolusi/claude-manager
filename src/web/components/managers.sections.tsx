import { useState } from "react";
import { Activity, ChevronRight, Layers, MessageSquare, Radio, SquareTerminal, Users } from "lucide-react";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { ManagerList, type ManagerListProps } from "@/components/managers.list.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { filterRows, GROUP_LABEL, isFiltered, NO_FILTERS, optionsOf, SOURCE_LABEL, type Filters, type Source, type StatusGroup, type UnifiedRow } from "@/lib/managers.unified.ts";

export const RUNNING_EMPTY = "No managers are running. Start one with New manager, or run `claude --agent manager` in a project.";
export const SAVED_NOTE = "Not running — send a message or Resume to start. Nothing here uses tokens until then.";
type Base = Omit<ManagerListProps, "rows" | "caption">;

const count = (rows: readonly UnifiedRow[], pick: (r: UnifiedRow) => string | null, v: string) => rows.filter((r) => pick(r) === v).length;

/** The four facets of the running list, with live counts. */
function facets(rows: readonly UnifiedRow[], f: Filters, set: (f: Filters) => void): FacetDef[] {
  const opts = (pick: (r: UnifiedRow) => string | null, label: (v: string) => string = (v) => v) =>
    optionsOf(rows, pick).map((v) => ({ value: v, label: label(v), count: count(rows, pick, v) }));
  return [
    { id: "status", label: "Status", icon: Activity, options: (["working", "attention", "idle"] as StatusGroup[]).map((v) => ({ value: v, label: GROUP_LABEL[v], count: count(rows, (r) => r.group, v) })), selected: f.status, onChange: (v) => set({ ...f, status: v as StatusGroup[] }) },
    { id: "source", label: "Source", icon: Radio, options: (["dashboard", "terminal"] as Source[]).map((v) => ({ value: v, label: SOURCE_LABEL[v], icon: v === "terminal" ? SquareTerminal : MessageSquare, count: count(rows, (r) => r.source, v) })), selected: f.source, onChange: (v) => set({ ...f, source: v as Source[] }) },
    { id: "division", label: "Division", icon: Users, options: opts((r) => r.division), selected: f.division, onChange: (v) => set({ ...f, division: v }) },
    { id: "project", label: "Project", icon: Layers, options: opts((r) => r.name), selected: f.project, onChange: (v) => set({ ...f, project: v }) },
  ];
}

/** "Running now": every live manager, host or terminal, with search and filters. */
export function RunningSection({ rows, ...p }: Base & { rows: readonly UnifiedRow[] }) {
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const shown = filterRows(rows, f);
  return (
    <section aria-labelledby="running-h" className="flex flex-col gap-3">
      <h2 id="running-h" className="flex items-baseline gap-2 text-base font-semibold">Running now<span className="text-sm font-normal text-muted-foreground tabular-nums">{rows.length}</span></h2>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{RUNNING_EMPTY}</p>
      ) : (
        <>
          <TableToolbar
            search={{ value: f.q, onChange: (q) => setF((x) => ({ ...x, q })), placeholder: "Search project, division or agent", label: "Search running managers" }}
            facets={facets(rows, f, setF)}
            onReset={() => setF(NO_FILTERS)}
            summary={isFiltered(f) ? `${shown.length} of ${plural(rows.length, "manager")}` : undefined}
          />
          {shown.length === 0
            ? <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-sm text-muted-foreground"><p>No running managers match these filters.</p><Button size="sm" variant="outline" onClick={() => setF(NO_FILTERS)} className="max-sm:min-h-11">Clear filters</Button></div>
            : <ManagerList {...p} rows={shown} caption="Running managers" />}
        </>
      )}
    </section>
  );
}

/** "Saved managers (not running)": host chat managers that sleep or stopped; collapsed so they never read as active. */
export function SavedSection({ rows, ...p }: Base & { rows: readonly UnifiedRow[] }) {
  if (rows.length === 0) return null;
  return (
    <details className="group flex flex-col rounded-lg border bg-card/50">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 transition-transform group-open:rotate-90" />
        Saved managers (not running)
        <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
      </summary>
      <div className="flex flex-col gap-2 border-t p-3">
        <p className="text-xs text-muted-foreground">{SAVED_NOTE}</p>
        <ManagerList {...p} rows={rows} caption="Saved managers" />
      </div>
    </details>
  );
}
