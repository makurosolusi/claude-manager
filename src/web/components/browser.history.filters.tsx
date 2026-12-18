import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { HISTORY_OUTCOMES, type HistoryOutcome } from "../../browser/browser.history.types.ts";
import type { HistoryManager } from "@/components/browser.history.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import { outcomeLabel } from "@/lib/browser.labels.ts";
import { filterCount, NO_FILTERS, projectNames, type HistoryFilters } from "@/lib/browser.history.view.ts";
import { driverOf } from "@/lib/browser.who.ts";
import { cn } from "@/lib/cn.ts";

interface Props { value: HistoryFilters; onChange: (f: HistoryFilters) => void; managers: readonly HistoryManager[] }

/** Manager, project, outcome and day filters of the History tab. On a phone they fold behind a "Filters (n)" button. */
export function HistoryFiltersBar({ value, onChange, managers }: Props) {
  const [open, setOpen] = useState(false);
  const set = (patch: Partial<HistoryFilters>) => onChange({ ...value, ...patch });
  const count = filterCount(value);
  const outcome = (o: HistoryOutcome | "", label: string) => (
    <button key={o || "all"} type="button" aria-pressed={value.outcome === o} onClick={() => set({ outcome: o })}
      className="h-hit rounded-md px-2.5 text-ui text-muted-foreground hover:bg-accent aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs focus-ring max-sm:h-touch">{label}</button>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 sm:hidden">
        <Button size="sm" variant="outline" aria-expanded={open} aria-controls="history-filters" onClick={() => setOpen(!open)} className="min-h-11"><SlidersHorizontal aria-hidden />Filters{count > 0 && ` (${count})`}</Button>
        {count > 0 && <Button size="sm" variant="ghost" onClick={() => onChange(NO_FILTERS)} className="min-h-11">Clear</Button>}
      </div>
      <div id="history-filters" role="search" aria-label="Filter history" className={cn("flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch", !open && "max-sm:hidden")}>
        <Select label="Manager" value={value.manager} onChange={(e) => set({ manager: e.target.value })} className="w-44 max-sm:w-full">
          <option value="">All managers</option>
          {managers.map((m) => driverOf(m.id, managers, m.agent)).filter((d) => !value.project || d.project === value.project)
            .map((d) => <option key={d.id} value={d.id ?? ""}>{d.project ? `${d.call} · ${d.project}` : d.call}</option>)}
        </Select>
        <Select label="Project" value={value.project} onChange={(e) => set({ project: e.target.value, manager: "" })} className="w-40 max-sm:w-full">
          <option value="">All projects</option>
          {projectNames(managers).map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
        <div role="group" aria-label="Outcome" className="flex flex-wrap gap-0.5 rounded-lg bg-muted p-0.5">
          {outcome("", "All")}{HISTORY_OUTCOMES.map((o) => outcome(o, outcomeLabel(o)))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">From<Input type="date" value={value.from} onChange={(e) => set({ from: e.target.value })} className="w-auto max-sm:flex-1" /></label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">To<Input type="date" value={value.to} onChange={(e) => set({ to: e.target.value })} className="w-auto max-sm:flex-1" /></label>
        {count > 0 && <Button size="sm" variant="ghost" onClick={() => onChange(NO_FILTERS)} className="max-sm:hidden">Clear filters</Button>}
      </div>
    </div>
  );
}
