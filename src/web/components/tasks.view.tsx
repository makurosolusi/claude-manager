import { useEffect, useMemo, useState } from "react";
import { LayoutGrid, List, Plus, Search } from "lucide-react";
import { CreateTask, type ManagerChoice } from "@/components/tasks.create.tsx";
import { AnalyticsStrip } from "@/components/tasks.analytics.tsx";
import { TasksBoard } from "@/components/tasks.board.tsx";
import { TaskDrawer } from "@/components/tasks.drawer.tsx";
import { RemoteTasks, TasksList } from "@/components/tasks.list.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/cn.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { useInbox, useTasks } from "@/lib/tasks.client.ts";
import { TasksInbox } from "@/components/tasks.inbox.tsx";
import { tasksHref } from "@/lib/tasks.route.ts";
import { distinct, filtersOf, paramsOf, remoteRows, STATUS_LABEL, tasksSummary, type TaskFilters } from "@/lib/tasks.view.ts";
import { chatTitle, type Recents } from "@/lib/workspace.use.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { parseTaskRef, taskRef, TASK_STATUSES, type Task, type TaskStatus } from "../../tasks/tasks.types.ts";

const SEARCH_DEBOUNCE_MS = 300;
const seg = (on: boolean) => cn("inline-flex h-9 items-center gap-1.5 px-3 text-sm max-sm:min-h-11", on ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent");

interface Props { params: URLSearchParams; root: WorkspaceRoot | undefined; recents: Recents; readOnly: boolean }

/** The Workspace Tasks tab: Board or List, filters, analytics, the New task form and the task drawer. */
export function TasksView({ params, root, recents, readOnly }: Props) {
  const f = filtersOf(params);
  const taskId = parseTaskRef(params.get("task") ?? "");
  const { local } = useDashboardPlace();
  const t = useTasks(f, root?.id);
  const inbox = useInbox(f.thisProject ? root?.id : undefined);
  const openTasks = useMemo(() => t.items.filter((i) => i.status !== "done" && i.status !== "cancelled" && i.kind !== "step").map((i) => ({ id: i.id, title: i.title })), [t.items]);
  const now = Date.now();
  // Filters and closing a task replace the history entry, so browser Back leaves Tasks instead of stepping through filter changes.
  const go = (next: TaskFilters, task: number | null = taskId) => location.replace(tasksHref(params, paramsOf(next, task == null ? null : taskRef(task))));
  const taskHref = (id: number) => tasksHref(params, paramsOf(f, taskRef(id)));
  const [q, setQ] = useState(f.q);
  useEffect(() => setQ(f.q), [f.q]);
  useEffect(() => {
    if (q === f.q) return;
    const h = setTimeout(() => { location.replace(tasksHref(params, paramsOf({ ...f, q }, taskId == null ? null : taskRef(taskId)))); }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(h);
  }, [q]);
  const [creating, setCreating] = useState(false);
  const managers: ManagerChoice[] = recents.live.map((m) => ({ id: m.id, label: chatTitle(m) }));
  const labelOf = (id: string) => managers.find((m) => m.id === id)?.label ?? `Manager ${id.slice(0, 8)} (removed)`;
  const newest = [...recents.live].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0]?.id ?? "";
  const defaultManager = params.get("chat") && managers.some((m) => m.id === params.get("chat")) ? params.get("chat")! : newest;
  const managerIds = useMemo(() => distinct([...t.items.map((i) => i.managerId), f.manager]), [t.items, f.manager]);
  const agents = useMemo(() => distinct([...t.items.map((i) => i.assigneeName), f.agent]), [t.items, f.agent]);
  const remote = f.allMachines && local === true ? remoteRows(t.remotes, f) : [];
  const toggle = (s: TaskStatus) => go({ ...f, statuses: f.statuses.includes(s) ? f.statuses.filter((x) => x !== s) : [...f.statuses, s] });
  const chatHref = (x: Task) => (x.managerId && x.why !== "manager removed" ? workspaceHref(x.cwd, x.managerId) : null);
  const empty = !t.loading && !t.error && t.items.length === 0 && remote.length === 0;
  return (
    <div className={cn("flex w-full flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 sm:px-4", f.mode === "list" && "mx-auto max-w-[1200px]")}>
      <p data-tasks-summary className="text-xs text-muted-foreground tabular-nums">{t.loading && t.items.length === 0 ? "Loading tasks…" : tasksSummary(t.items, t.counts)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="View" className="inline-flex overflow-hidden rounded-md border">
          <button type="button" aria-pressed={f.mode === "board"} onClick={() => go({ ...f, mode: "board" })} className={seg(f.mode === "board")}><LayoutGrid aria-hidden className="size-4" />Board</button>
          <button type="button" aria-pressed={f.mode === "list"} onClick={() => go({ ...f, mode: "list" })} className={seg(f.mode === "list")}><List aria-hidden className="size-4" />List</button>
        </div>
        {local !== false && <div role="group" aria-label="Machines" className="inline-flex overflow-hidden rounded-md border">
          <button type="button" aria-pressed={!f.allMachines} onClick={() => go({ ...f, allMachines: false })} className={seg(!f.allMachines)}>This machine</button>
          <button type="button" aria-pressed={f.allMachines} onClick={() => go({ ...f, allMachines: true })} className={seg(f.allMachines)}>All machines</button>
        </div>}
        {!readOnly && root && <Button size="sm" onClick={() => setCreating(true)} className="ml-auto"><Plus aria-hidden />New task</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-40 flex-1 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:min-h-11">
          <Search aria-hidden className="size-3.5 text-muted-foreground" />
          <input type="search" aria-label="Search tasks" placeholder="Search tasks" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 bg-transparent outline-hidden" />
        </label>
        <Select label="Project" value={f.thisProject ? "this" : "all"} onChange={(e) => go({ ...f, thisProject: e.target.value === "this" })}>
          <option value="this">{root ? root.name : "This project"}</option><option value="all">All projects</option>
        </Select>
        <Select label="Manager" value={f.manager} onChange={(e) => go({ ...f, manager: e.target.value })}>
          <option value="">All managers</option>{managerIds.map((id) => <option key={id} value={id}>{labelOf(id)}</option>)}
        </Select>
        <Select label="Agent" value={f.agent} onChange={(e) => go({ ...f, agent: e.target.value })}>
          <option value="">All agents</option>{agents.map((a) => <option key={a} value={a}>{a}</option>)}
        </Select>
      </div>
      <ScrollFade className="-mx-1 shrink-0 px-1 py-0.5">
        <div role="group" aria-label="Status" className="flex w-max gap-1.5">
          {TASK_STATUSES.map((s) => (
            <button key={s} type="button" aria-pressed={f.statuses.includes(s)} onClick={() => toggle(s)} className={cn("inline-flex h-7 flex-none items-center rounded-full border px-2.5 text-xs whitespace-nowrap focus-ring max-sm:min-h-11", f.statuses.includes(s) ? "border-foreground bg-accent font-medium" : "text-muted-foreground hover:bg-accent")}>{STATUS_LABEL[s]}{t.counts ? ` ${t.counts[s]}` : ""}</button>
          ))}
        </div>
      </ScrollFade>
      <TasksInbox items={inbox.items} now={now} readOnly={readOnly} open={openTasks} onFiled={() => { inbox.reload(); t.reload(); }} />
      <AnalyticsStrip project={f.thisProject ? root?.id : undefined} now={now} rev={t.items.length} />
      {t.error && <p role="alert" className="text-sm text-tone-danger-fg">Could not read the tasks: {t.error} <button type="button" onClick={t.reload} className="underline">Retry</button></p>}
      {t.loading && t.items.length === 0 && <div role="status" aria-label="Loading tasks" className="h-32 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />}
      {empty && <EmptyState size="compact" icon={List} title="No tasks here" line={f.q || f.statuses.length || f.manager || f.agent ? "No task matches these filters." : "The manager's tasks and the ones you create show up here."} />}
      {t.items.length > 0 && (f.mode === "board" ? <TasksBoard items={t.items} counts={t.counts} nexts={t.columnNext} onMore={t.loadMoreColumn} href={taskHref} now={now} readOnly={readOnly} onMoved={t.reload} /> : <TasksList items={t.items} href={taskHref} now={now} more={t.next != null} onMore={t.loadMore} />)}
      <RemoteTasks rows={remote} now={now} />
      <TaskDrawer taskId={taskId} onClose={() => go(f, null)} readOnly={readOnly} taskHref={taskHref} chatHref={chatHref} onChanged={t.reload} now={now} />
      {root && <CreateTask open={creating} onClose={() => setCreating(false)} cwd={root.id} managers={managers} defaultManager={defaultManager}
        parents={openTasks} onCreated={t.reload} />}
    </div>
  );
}
