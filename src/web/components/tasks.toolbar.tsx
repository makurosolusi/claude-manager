import type { RefObject } from "react";
import { Activity, ChartGantt, FileText, Layers, LayoutGrid, List, Plus, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { SearchField } from "@/components/search.field.tsx";
import { FIND_WORDS } from "@/components/search.results.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/cn.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { Z } from "@/lib/layers.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { TAB_LABEL, TASKS_TABS, type TaskFilters, type TasksTab } from "@/lib/tasks.view.ts";
import { words } from "../../lang/lang.ts";

// Narrower padding on a phone: at 390 px the four view tabs overflowed by a few px and the fade cut the last one ("Docs").
const seg = (on: boolean) => cn("inline-flex h-9 items-center gap-1.5 px-3 text-sm whitespace-nowrap max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center max-sm:px-2.5", on ? cn(SELECTED_FILL, "font-medium") : "text-muted-foreground hover:bg-accent");

const TAB_ICON: Readonly<Record<TasksTab, LucideIcon>> = { needs: NEEDS_ICON, active: Activity, all: Layers, docs: FileText };

/** How many of the Filters popover's filters are not at their default. */
export const filterCount = (f: Pick<TaskFilters, "thisProject" | "manager" | "agent" | "allMachines">): number =>
  [!f.thisProject, !!f.manager, !!f.agent, f.allMachines].filter(Boolean).length;

interface Props {
  f: TaskFilters;
  go: (next: TaskFilters) => void;
  q: string;
  setQ: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** "Needs you" count on its tab; null hides it. */
  needs: number | null;
  projectName: string;
  /** The all-projects page: no project switch. */
  allProjects?: boolean;
  managerIds: string[];
  labelOf: (id: string) => string;
  agents: string[];
  /** Whether this dashboard can list other machines. */
  machines: boolean;
  /** Absent: no New task button. */
  onNew?: () => void;
}

const SAY = words(
  {
    views: "Views", filters: "Filters", project: "Project", allProjects: "All projects", manager: "Manager", allManagers: "All managers", agent: "Agent", allAgents: "All agents",
    machines: "Machines", thisMachine: "This machine", allMachines: "All machines", layout: "Layout", board: "Board", list: "List", timeline: "Timeline", create: "New task",
  },
  {
    views: "Tampilan", filters: "Filter", project: "Proyek", allProjects: "Semua proyek", manager: "Manager", allManagers: "Semua manager", agent: "Agent", allAgents: "Semua agent",
    machines: "Mesin", thisMachine: "Mesin ini", allMachines: "Semua mesin", layout: "Tata letak", board: "Board", list: "List", timeline: "Timeline", create: "Tugas baru",
  },
);

/** The Tasks command row: view tabs, search (`/`), one Filters popover, Board or List, and New task (`n`). Wraps on a phone. */
export function TasksToolbar({ f, go, q, setQ, searchRef, needs, projectName, allProjects = false, managerIds, labelOf, agents, machines, onNew }: Props) {
  // On the timeline only the project choice and the search act: the popover holds nothing else.
  const timeline = f.mode === "timeline";
  const n = filterCount(timeline ? { thisProject: allProjects || f.thisProject, manager: "", agent: "", allMachines: false } : allProjects ? { ...f, thisProject: true } : f);
  const say = SAY();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ScrollFade className="max-w-full shrink-0" keep="[aria-pressed=true]" keepKey={f.tab}>
        <div role="group" aria-label={say.views}className="inline-flex w-max overflow-hidden rounded-md bg-foreground/[0.04]">
          {TASKS_TABS.map((tab) => {
            const Icon = TAB_ICON[tab];
            return <button key={tab} type="button" aria-pressed={f.tab === tab} onClick={() => go({ ...f, tab, mode: timeline && tab !== "all" ? "board" : f.mode })} className={seg(f.tab === tab)}>
              <Icon aria-hidden className="size-4 shrink-0" />{TAB_LABEL()[tab]}{tab === "needs" && needs != null && <span className="tabular-nums">({needs})</span>}
            </button>;
          })}
        </div>
      </ScrollFade>
      <SearchField ref={searchRef} shortcut label={FIND_WORDS().tasks} value={q} onChange={setQ} className="min-w-40 flex-1" />
      {!(timeline && allProjects) && <details className="relative">
        <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-accent focus-ring max-sm:min-h-11">
          <SlidersHorizontal aria-hidden className="size-4" />{say.filters}{n > 0 && <span className="tabular-nums">({n})</span>}
        </summary>
        <div className={cn(Z.raised, "absolute right-0 mt-1 flex w-72 max-w-[calc(100vw-1.5rem)] flex-col gap-2 rounded-md border bg-popover p-3 shadow-md max-sm:fixed max-sm:inset-x-3 max-sm:right-auto max-sm:w-auto")}>
          {!allProjects && <Select label={say.project} value={f.thisProject ? "this" : "all"} onChange={(e) => go({ ...f, thisProject: e.target.value === "this" })}>
            <option value="this">{projectName}</option><option value="all">{say.allProjects}</option>
          </Select>}
          {!timeline && <><Select label={say.manager} value={f.manager} onChange={(e) => go({ ...f, manager: e.target.value })}>
            <option value="">{say.allManagers}</option>{managerIds.map((id) => <option key={id} value={id}>{labelOf(id)}</option>)}
          </Select>
          <Select label={say.agent} value={f.agent} onChange={(e) => go({ ...f, agent: e.target.value })}>
            <option value="">{say.allAgents}</option>{agents.map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
          {machines && <div role="group" aria-label={say.machines} className="inline-flex overflow-hidden rounded-md bg-foreground/[0.04]">
            <button type="button" aria-pressed={!f.allMachines} onClick={() => go({ ...f, allMachines: false })} className={cn(seg(!f.allMachines), "flex-1 justify-center")}>{say.thisMachine}</button>
            <button type="button" aria-pressed={f.allMachines} onClick={() => go({ ...f, allMachines: true })} className={cn(seg(f.allMachines), "flex-1 justify-center")}>{say.allMachines}</button>
          </div>}</>}
        </div>
      </details>}
      {f.tab !== "needs" && <div role="group" aria-label={say.layout}className="inline-flex overflow-hidden rounded-md bg-foreground/[0.04]">
        <button type="button" aria-pressed={f.mode === "board"} aria-label={say.board} onClick={() => go({ ...f, mode: "board" })} className={seg(f.mode === "board")}><LayoutGrid aria-hidden className="size-4" /><span className="max-sm:sr-only">{say.board}</span></button>
        <button type="button" aria-pressed={f.mode === "list"} aria-label={say.list} onClick={() => go({ ...f, mode: "list" })} className={seg(f.mode === "list")}><List aria-hidden className="size-4" /><span className="max-sm:sr-only">{say.list}</span></button>
        <button type="button" aria-pressed={timeline} aria-label={say.timeline} onClick={() => go({ ...f, tab: "all", mode: "timeline" })} className={seg(timeline)}><ChartGantt aria-hidden className="size-4" /><span className="max-sm:sr-only">{say.timeline}</span></button>
      </div>}
      {onNew && <Button size="sm" onClick={onNew} aria-keyshortcuts="n" className="ml-auto"><Plus aria-hidden />{say.create}</Button>}
    </div>
  );
}
