import { useEffect, useMemo, useRef, useState } from "react";
import { ChartColumn, FileText, List } from "lucide-react";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { CreateTask, type ManagerChoice } from "@/components/tasks.create.tsx";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { isHostDownText } from "@/lib/host.down.ts";
import { AnalyticsStrip } from "@/components/tasks.analytics.tsx";
import { LastActivity } from "@/components/tasks.activity.tsx";
import { NeedsSection, useProjectNeeds } from "@/components/needs.list.tsx";
import { AttentionStrip } from "@/components/tasks.attention.tsx";
import { TasksBoard } from "@/components/tasks.board.tsx";
import { TaskDrawer } from "@/components/tasks.drawer.tsx";
import { StateHistory } from "@/components/gantt.history.tsx";
import { RemoteTasks, TasksList } from "@/components/tasks.list.tsx";
import { TasksToolbar } from "@/components/tasks.toolbar.tsx";
import { JourneyProjects } from "@/components/journey.timeline.projects.tsx";
import { JourneyTimeline } from "@/components/journey.timeline.view.tsx";
import { EmptyState, type EmptyAction } from "@/components/empty.state.tsx";
import { PanelSection } from "@/components/panel.section.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { projectRoot } from "@/lib/project.root.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { pageKey } from "@/lib/tasks.board.keys.ts";
import { useLastActivity } from "@/lib/tasks.activity.ts";
import { useInbox, useTasks } from "@/lib/tasks.client.ts";
import { attention } from "@/lib/tasks.signals.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { rangeOf, rangeParams, TASKS_ROUTE, taskOf, tasksHref, tasksPlace } from "@/lib/tasks.route.ts";
import { DEFAULT_FILTERS, distinct, filtersOf, paramsOf, readFilters, remoteRows, STATUS_LABEL, tabColumns, type TaskFilters } from "@/lib/tasks.view.ts";
import type { JourneyRange } from "@/lib/journey.timeline.scale.ts";
import type { TimelineBar, TimelineRow } from "../../tasks/timeline.types.ts";
import { chatTitle, type Recents } from "@/lib/workspace.use.ts";
import { loadInsightsOpen, saveInsightsOpen } from "@/lib/tasks.insights.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { words } from "../../lang/lang.ts";
import { taskRef, TASK_STATUSES, type Task, type TaskStatus } from "../../tasks/tasks.types.ts";

const SEARCH_DEBOUNCE_MS = 300;
/** Rows of "Needs you" and cards of "For the team" shown above the board on the other tabs; the Needs you tab shows them all. */
const STRIP_MAX = 3;

const SAY = words(
  {
    newTask: "New task", clear: "Clear filters", thisProject: "This project", status: "Status", insights: "Activity and numbers",
    failed: (why: string) => `Could not read the tasks: ${why}`, retry: "Retry", loading: "Loading tasks", noDocs: "No documents here", docsLine: "Research and plan documents of the project show up here.",
    noTasks: "No tasks here", filtered: "No task matches these filters.", tasksLine: "The manager's tasks and the ones you create show up here.",
  },
  {
    newTask: "Tugas baru", clear: "Kosongkan filter", thisProject: "Proyek ini", status: "Status", insights: "Aktivitas dan angka",
    failed: (why) => `Tugas tidak bisa dibaca: ${why}`, retry: "Coba lagi", loading: "Memuat tugas", noDocs: "Tidak ada dokumen di sini", docsLine: "Dokumen riset dan rencana proyek tampil di sini.",
    noTasks: "Tidak ada tugas di sini", filtered: "Tidak ada tugas yang cocok dengan filter ini.", tasksLine: "Tugas dari manager dan yang Anda buat tampil di sini.",
  },
);

const isFiltered = (f: TaskFilters) =>!!(f.q || f.statuses.length || f.manager || f.agent);

/** Actions of the "No tasks here" state: "Clear filters" first when a filter hides tasks, and "New task" when the owner can create one. */
export function emptyActions(f: TaskFilters, go: (next: TaskFilters) => void, onNew?: () => void): { action?: EmptyAction; secondary?: EmptyAction } {
  const create = onNew ? { label: SAY().newTask, onClick: onNew } : undefined;
  if (!isFiltered(f)) return { action: create };
  return { action: { label: SAY().clear,onClick: () => go({ ...f, q: "", statuses: [], manager: "", agent: "" }) }, secondary: create };
}

interface Props {
  params: URLSearchParams; root: WorkspaceRoot | undefined; recents: Recents & { outage?: Error }; readOnly: boolean;
  /** The `#/tasks` page: every visible project, each item named, links stay on that page. */
  global?: boolean;
  /** The known project folders: the all-projects timeline links to them. */
  roots?: readonly WorkspaceRoot[];
  /** The New task form's open state, when the page's own header opens it. */
  create?: { open: boolean; set: (open: boolean) => void };
}

/** The Workspace Tasks tab: view tabs, what needs the owner, what the team has to look at, Board, List or Timeline, Insights (activity and analytics), the New task form and the task drawer. */
export function TasksView({ params, root, recents, readOnly, global = false, roots, create }: Props) {
  const f: TaskFilters = global ? { ...filtersOf(params), thisProject: false, visibleOnly: true } : filtersOf(params);
  const timeline = f.mode === "timeline";
  const range = rangeOf(params);
  const hrefOf = (extra: Record<string, string>, shown: JourneyRange = range) =>
    tasksHref(params, extra.mode === "timeline" ? { ...extra, ...rangeParams(shown) } : extra, global ? TASKS_ROUTE : undefined);
  const taskId = taskOf(params);
  const { local } = useDashboardPlace();
  const hidePaths = usePrivacy();
  // The timeline reads its own rows; this list then only feeds New task and the drawer, so the filters that do not act stay out of it.
  const t = useTasks(timeline ? { ...f, manager: "", agent: "", statuses: [], q: "", allMachines: false } : readFilters(f), root?.id);
  const inbox = useInbox(f.thisProject ? root?.id : undefined, f.visibleOnly === true);
  const openTasks = useMemo(() => t.items.filter((i) => i.status !== "done" && i.status !== "cancelled" && i.kind !== "step").map((i) => ({ id: i.id, title: i.title })), [t.items]);
  const now = Date.now();
  const signals = useMemo(() => attention(t.items, inbox.items, now), [t.items, inbox.items, Math.floor(now / 60_000)]);
  // Filters and closing a task replace the history entry, so browser Back leaves Tasks instead of stepping through filter changes.
  const go = (next: TaskFilters, task: number | null = taskId) => location.replace(hrefOf(paramsOf(next, task == null ? null : taskRef(task))));
  const taskHref = (id: number) => hrefOf(paramsOf(f, taskRef(id)));
  const needsHref = hrefOf(paramsOf({ ...f, tab: "needs" }));
  const [q, setQ] = useState(f.q);
  useEffect(() => setQ(f.q), [f.q]);
  useEffect(() => {
    if (q === f.q) return;
    const h = setTimeout(() => { location.replace(hrefOf(paramsOf({ ...f, q }, taskId == null ? null : taskRef(taskId)))); }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(h);
  }, [q]);
  const own = useState(false);
  const [creating, setCreating] = create ? [create.open, create.set] : own;
  const canCreate = !readOnly && (global || !!root);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const what = pageKey(e.key, { tag: el?.tagName ?? "", editable: !!el?.isContentEditable, mod: e.ctrlKey || e.metaKey || e.altKey });
      if (!what || (what === "new" && !canCreate) || (what === "search" && !search.current) || taskId != null || creating) return;
      e.preventDefault();
      if (what === "search") search.current?.focus();
      else setCreating(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canCreate, taskId, creating]);
  const managers: ManagerChoice[] = recents.live.map((m) => ({ id: m.id, label: chatTitle(m) }));
  // A new task needs a folder: the open project, or on the all-projects page the one picked (first that has a chat).
  const inside = (cwd: string, folder: string) => cwd === folder || cwd.startsWith(`${folder}/`);
  // Temp folders only when there is nothing else, so the form still has a project to offer.
  const there = global ? (roots ?? []).filter((r) => r.kind !== "missing") : [];
  const lasting = there.filter((r) => r.kind !== "temp");
  const folders = lasting.length ? lasting : there;
  const [picked, setPicked] = useState("");
  const target = global ? folders.find((r) => r.id === picked) ?? folders.find((r) => recents.live.some((m) => inside(m.cwd, r.id))) ?? folders[0] : root;
  const activity = useLastActivity(managers, t.items.length);
  const managerWords = useManagerLabel();
  const labelOf = (id: string) => managers.find((m) => m.id === id)?.label ?? managerWords(id);
  const here = target ? recents.live.filter((m) => inside(m.cwd, target.id)) : [];
  const newest = [...here].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0]?.id ?? "";
  const defaultManager = here.some((m) => m.id === params.get("chat")) ? params.get("chat")! : newest;
  const managerIds = useMemo(() => distinct([...t.items.map((i) => i.managerId), f.manager]), [t.items, f.manager]);
  const agents = useMemo(() => distinct([...t.items.map((i) => i.assigneeName), f.agent]), [t.items, f.agent]);
  const taskIds = useMemo(() => new Set(t.items.map((i) => i.id)), [t.items]);
  const project = f.thisProject && root ? { root: root.id, tasks: taskIds } : undefined;
  const { count } = useProjectNeeds(project);
  const needs = f.tab === "needs";
  const remote = f.allMachines && local === true && !needs && f.tab !== "docs" ? remoteRows(t.remotes, f) : [];
  const toggle = (s: TaskStatus) => go({ ...f, statuses: f.statuses.includes(s) ? f.statuses.filter((x) => x !== s) : [...f.statuses, s] });
  // Every project's chats, once read: a list that could not be read must not call a manager gone.
  const chats = recents.loaded && !recents.outage ? recents.all ?? recents.live : undefined;
  const chatHref = (x: Task) => (x.managerId && x.why !== "manager removed" ? workspaceHref(x.cwd, x.managerId) : null);
  const reload = () => { inbox.reload(); t.reload(); };
  const empty = !needs && !t.loading && !t.error && t.items.length === 0 && remote.length === 0;
  const filtered = isFiltered(f);
  const acts = emptyActions(f, go, canCreate ? () => setCreating(true) : undefined);
  const onRange = (next: JourneyRange) => location.replace(hrefOf(paramsOf(f, taskId == null ? null : taskRef(taskId)), next));
  // The row's Ask already pointed at the task; beside that very chat (the side panel) there is nowhere to go.
  const askFor = ({ managerId, chatOpen }: TimelineRow) => (managerId && chatOpen
    ? () => { if (!(tasksPlace(params) === "panel" && params.get("chat") === managerId)) location.hash = workspaceHref(undefined, managerId); }
    : undefined);
  // The open task's bar, as the chart last read it: the drawer draws its history over time.
  const [opened, setOpened] = useState<TimelineBar>();
  // Off the timeline nothing reads it again, so an earlier look must not be drawn later.
  if (!timeline && opened) setOpened(undefined);
  const shared = { kind: "tasks", range, onRange, hidePaths, q: f.q,onAskFor: askFor, openId: taskId, onBar: setOpened, onOpen: (bar: TimelineBar) => { setOpened(bar); location.hash = taskHref(bar.id); } } as const;
  const projectHref = (place: { root: string }) => {
    const known = projectRoot(place.root, roots);
    return known && workspaceHref(known.id, undefined, { ...paramsOf({ ...DEFAULT_FILTERS, mode: "timeline" }), ...rangeParams(range) });
  };
  // Insights (Last activity, Analytics) is one closed line until opened, so the board starts near the top.
  const say = SAY();
  return (
    // On #/tasks the shell already pads the page (the -mx-1 px-1 only keeps focus rings unclipped); in the Workspace this view pads itself.
    <div className={cn("flex flex-1 flex-col gap-3 overflow-y-auto py-3", global ? "-mx-1 px-1" : "w-full px-3 sm:px-4", f.mode === "list" && "max-w-[1200px]", f.mode === "list" && !global && "mx-auto")}>
      <TasksToolbar f={f} go={go} q={q} setQ={setQ} searchRef={search} needs={count || null} projectName={root ? root.name : say.thisProject} allProjects={global}
        managerIds={managerIds} labelOf={labelOf} agents={agents} machines={local !== false} onNew={canCreate && !global ? () => setCreating(true) : undefined} />
      {f.mode === "list" && !needs && (
        <ScrollFade className="-mx-1 shrink-0 px-1 py-0.5">
          <div role="group" aria-label={say.status}className="flex w-max gap-1.5">
            {TASK_STATUSES.map((s) => (
              <button key={s} type="button" aria-pressed={f.statuses.includes(s)} onClick={() => toggle(s)} className={cn("inline-flex h-7 flex-none items-center rounded-full border px-2.5 text-xs whitespace-nowrap focus-ring max-sm:min-h-11", f.statuses.includes(s) ? cn(SELECTED, "font-medium") : "text-muted-foreground hover:bg-accent")}>{STATUS_LABEL()[s]}{t.counts ? ` ${t.counts[s]}` : ""}</button>
            ))}
          </div>
        </ScrollFade>
      )}
      {timeline && (f.thisProject && root
        ? <JourneyTimeline {...shared} project={root.id} />
        : <JourneyProjects {...shared} projectHref={projectHref} />)}
      {!timeline && f.tab !== "docs" && <NeedsSection q={f.q} readOnly={readOnly} limit={needs ? undefined : STRIP_MAX} allHref={needs ? undefined : needsHref} onDone={reload} project={project} />}
      {!timeline && f.tab !== "docs" && (!t.loading || t.items.length > 0) && (
        <AttentionStrip signals={signals} now={now} readOnly={readOnly} stale={t.restored || inbox.restored} href={taskHref} open={openTasks} onChanged={reload} managers={chats} limit={needs ? undefined : STRIP_MAX} allHref={needs ? undefined : needsHref} />
      )}
      {!timeline && !needs && f.tab !== "docs" && t.items.length > 0 && (
        // A click (or Enter) on the summary arrives before the browser flips it, so what is remembered is the opposite of now.
        <div className="shrink-0" onClickCapture={(e) => { const s = (e.target as Element).closest("summary"); if (s) saveInsightsOpen(!(s.parentElement as HTMLDetailsElement).open); }}>
          <PanelSection icon={ChartColumn} title={say.insights}collapsible defaultOpen={loadInsightsOpen()}>
            <LastActivity rows={activity} />
            <AnalyticsStrip project={f.thisProject ? root?.id : undefined} visible={f.visibleOnly === true} now={now} rev={t.items.length}
              links={{ list: hrefOf(paramsOf({ ...f, tab: "all", mode: "list", statuses: [] })), task: taskHref }} />
          </PanelSection>
        </div>
      )}
      {!timeline && isHostDownText(t.error) && <HostDownNotice canStart={!readOnly} onStarted={reload} />}
      {!timeline && t.error && !isHostDownText(t.error) && <p role="alert" className="text-sm text-tone-danger-fg">{say.failed(t.error)} <button type="button" onClick={t.reload} className="underline">{say.retry}</button></p>}
      {!timeline && t.loading && t.items.length === 0 && <div role="status" aria-label={say.loading}className="h-32 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />}
      {!timeline && empty && (f.tab === "docs"
        ? <EmptyState size="compact" icon={FileText} title={say.noDocs} line={say.docsLine} />
        : <EmptyState size="compact" icon={List} title={say.noTasks} line={filtered ? say.filtered : say.tasksLine}
            {...acts} />)}
      {!timeline && !needs && t.items.length > 0 && (f.mode === "board"
        ? <TasksBoard items={t.items} counts={t.counts} nexts={t.columnNext} onMore={t.loadMoreColumn} href={taskHref} now={now} readOnly={readOnly} stale={t.restored} onMoved={t.reload} columns={tabColumns(f.tab)} showProject={global} />
        : <TasksList items={t.items} href={taskHref} now={now} more={t.next != null} onMore={t.loadMore} showProject={global} />)}
      <RemoteTasks rows={remote} now={now} />
      <TaskDrawer taskId={taskId} onClose={() => go(f, null)} readOnly={readOnly} taskHref={taskHref} chatHref={chatHref} onChanged={reload} now={now} managers={chats} hidePaths={hidePaths}
        life={opened && opened.id === taskId ? <StateHistory bar={opened} now={now} /> : undefined} />
      {(global || root) && <CreateTask open={creating} onClose={() => setCreating(false)} cwd={target?.id ?? ""} projects={global ? folders : undefined} reading={!roots} onProject={setPicked}
        managers={here.map((m) => ({ id: m.id, label: chatTitle(m) }))} defaultManager={defaultManager}
        parents={global ? openTasks.filter((p) => t.items.some((i) => i.id === p.id && !!target && inside(i.cwd, target.id))) : openTasks} onCreated={t.reload} />}
    </div>
  );
}
