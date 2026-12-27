// Reads and writes of the Tasks tab (/api/tasks), and the hook that keeps the page fresh.
import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxItem, InboxState, Task, TaskAnalytics, TaskDetail, TaskHistory, TaskListItem, TaskPage, TaskPriority, TaskStatus } from "../../tasks/tasks.types.ts";
import { TASKS_PAGE_DEFAULT, TASKS_TICK_MS } from "../../tasks/tasks.types.ts";
import type { UsualByKind } from "../../tasks/tasks.usual.kind.ts";
import { sendJson } from "./api.write.ts";
import { withQuery } from "./api.client.ts";
import { heldKey, hold as holdAnswer, peek } from "./api.store.ts";
import { useHeld } from "./held.use.ts";
import { whyOf } from "./managers.client.ts";
import { refreshNeeds } from "./needs.store.ts";
import { fetchNodes, fetchNodeStatus } from "./nodes.client.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { useDashboardPlace } from "./remote.only.ts";
import { appendColumn, COLUMN_LIMIT, columnStatuses, mergeColumns, type ColumnNexts } from "./tasks.columns.ts";
import { filterKey, mergeFirstPage, queryOf, type RemoteSource, type TaskFilters } from "./tasks.view.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { noteLost: (why: string) => `it is with the team again, but your note was not saved: ${why}` },
  { noteLost: (why) => `tugas sudah kembali ke tim, tetapi catatan Anda tidak tersimpan: ${why}` },
);

export const TASKS_PATH = "/api/tasks";
export { whyFailed };

export const fetchTasks = (q: Record<string, string | number | undefined>) => apiJson<TaskPage>("GET", withQuery(TASKS_PATH, q));
export const fetchTask = (id: number, historyBefore?: number) => apiJson<TaskDetail>("GET", withQuery(`${TASKS_PATH}/${id}`, { historyBefore }));
export const fetchAnalytics = (since: number, project?: string, visible?: boolean) => apiJson<TaskAnalytics>("GET", withQuery(`${TASKS_PATH}/analytics`, { since, project, visible: visible ? 1 : undefined }));
export const fetchUsual = (project: string) => apiJson<{ usual: UsualByKind }>("GET", withQuery(`${TASKS_PATH}/usual`, { project }));

/** The stores have no etag, so If-Match is the wildcard the header check needs (as in jobs.client). */
const write = <T>(path: string, body: unknown) => sendJson<T>("POST", path, body, "*");

/** What the create form sends: `cwd` is the open project, `managerId` the manager that gets the note (absent: unassigned, nobody is told). */
export interface NewTaskInput { title: string; body: string; priority: TaskPriority; cwd: string; parentId?: number; managerId?: string }
export const createTask = (input: NewTaskInput) => write<{ task: Task }>(TASKS_PATH, input);
export const setPriority = (id: number, priority: TaskPriority) => write<{ task: Task }>(`${TASKS_PATH}/${id}/priority`, { priority });
/** `from` is the status the board showed: the host answers 409 when the task moved since. `undo` takes back his last move. */
export const setStatus = (id: number, status: TaskStatus, from: TaskStatus, undo?: true) => acted(write<{ task: Task }>(`${TASKS_PATH}/${id}/status`, { status, from, undo }));
/**
 * Gives a task to a manager, or takes it back with `managerId` null. `from` is the manager the page showed (409 when it changed).
 * Undo of a give: `assignTask(id, null, managerId, reply.was?.status)`, which also puts a backlog task back.
 */
export const assignTask = (id: number, managerId: string | null, from: string | null, back?: "backlog") =>
  acted(write<{ task: Task; was?: { status: "backlog" } }>(`${TASKS_PATH}/${id}/assign`, { managerId, from, back }));
export const addComment = (id: number, text: string) => acted(write<{ history: TaskHistory }>(`${TASKS_PATH}/${id}/comments`, { text }));
/** Either may take the task off "Needs you" (tasks.parked.ts), so that list is read again at once. */
const acted = <T>(done: Promise<T>): Promise<T> => done.finally(() => void refreshNeeds());
/** Where a task sent back from `from` goes. A move to the status it has is no move, and would leave it parked on him. */
export const backTo = (from: TaskStatus): TaskStatus => (from === "in_progress" ? "todo" : "in_progress");

/** The task moved to the team, but his words did not reach it. */
export class NoteLost extends Error {}

/**
 * A task that waits on him goes to the team again, with what should change when he wrote it. The move first: only that one is
 * taken back by moving it again.
 */
export async function sendBack(id: number, note: string, from: TaskStatus = "review"): Promise<void> {
  await setStatus(id, backTo(from), from);
  if (!note) return;
  try {
    await addComment(id, note);
  } catch (e) {
    throw new NoteLost(SAY().noteLost(whyOf(e)), { cause: e });
  }
}

export const fetchInbox = (project?: string, visible?: boolean) => apiJson<{ items: InboxItem[] }>("GET", withQuery(`${TASKS_PATH}/inbox`, { project, visible: visible ? 1 : undefined }));
/** What the owner does with unfiled requests: a new task (`title`), a merge into an open task (`into`), "question" (no task) or drop. A 409 names the open task a new one repeats; `force` files it anyway. */
export interface FileInboxInput { ids: number[]; action: "task" | "merge" | "question" | "drop"; title?: string; into?: number; force?: boolean }
export const fileInbox = (input: FileInboxInput) => write<{ state: InboxState; task: Task | null }>(`${TASKS_PATH}/inbox/file`, input);
/** Creates docs/research/<slug>.md or docs/plans/<slug>.md for the open project and its board card; 409 when the file exists. */
export const createDoc = (cwd: string, kind: "research" | "plan", title: string) => write<{ path: string; task: Task }>(`${TASKS_PATH}/docs`, { cwd, kind, title });
export const promoteTask = (id: number) => write<{ task: Task }>(`${TASKS_PATH}/${id}/promote`, {});
export const closeTask = (id: number, reason: string) => write<{ task: Task }>(`${TASKS_PATH}/${id}/close`, { reason });

const NO_INBOX: InboxItem[] = [];

/** The project's unfiled owner requests, read again every poll while the tab is visible and on demand. */
export function useInbox(project: string | undefined, visible?: boolean): { items: InboxItem[]; error: string | null; restored?: boolean; reload: () => void } {
  const name = `${TASKS_PATH}/inbox?k=${encodeURIComponent(JSON.stringify([project ?? null, !!visible]))}`;
  const held = useHeld<{ items: InboxItem[] }>(name);
  const [fail, setFail] = useState<{ name: string; error: string } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => fetchInbox(project, visible).then(
      (r) => { if (alive) { holdAnswer(name, { items: r.items }); setFail(null); } },
      (e: unknown) => { if (alive) setFail({ name, error: whyFailed(e) }); },
    );
    void load();
    const stop = startVisiblePoll(load, TASKS_TICK_MS);
    return () => { alive = false; stop(); };
  }, [project, visible, name, tick]);
  return { items: held.data?.items ?? NO_INBOX, error: fail?.name === name ? fail.error : null, restored: held.restored, reload: () => setTick((t) => t + 1) };
}

export interface TasksState {
  items: TaskListItem[];
  counts: TaskPage["counts"] | undefined;
  /** Cursor of the next page; null at the end. */
  next: string | null;
  /** Board mode: the cursor of each column that has more cards. */
  columnNext: ColumnNexts;
  remotes: RemoteSource[];
  loading: boolean;
  error: string | null;
  /** The rows are from before a reload and not read again: nothing may start or close work from them. */
  restored?: boolean;
  reload: () => void;
  loadMore: () => void;
  /** Board mode: the next page of one column. */
  loadMoreColumn: (status: TaskStatus) => void;
}

/** One digest per machine from the node list plus each node's status; a node that cannot answer is skipped (its row would say "—"). */
async function loadRemotes(): Promise<RemoteSource[]> {
  const { nodes } = await fetchNodes();
  const lives = await Promise.all(nodes.map((n) => fetchNodeStatus(n.name).catch(() => null)));
  return nodes.map((n, i) => ({
    name: n.name, alias: n.alias, label: n.remote?.label ?? null, port: n.remote?.localPort ?? null, tunnelOn: !!n.remote?.tunnelOn,
    digest: lives[i]?.tasks,
  }));
}

const columnState = ({ items, nexts }: { items: TaskListItem[]; nexts: ColumnNexts }) => ({ items, columnNext: nexts });

/** What is held of one set of filters (view.tab.allow.ts keeps it over a reload). */
type Rows = Pick<TasksState, "items" | "counts" | "next" | "columnNext">;
const NO_ROWS: Rows = { items: [], counts: undefined, next: null, columnNext: {} };
const NO_REMOTES: RemoteSource[] = [];
/** Held between pages only: what another machine does now is not kept over a reload. */
const REMOTES_HELD = "/api/nodes?k=tasks";

/** Tasks for the filters, refreshed every 10 s while the tab is visible and on demand; list mode pages with `loadMore`. */
export function useTasks(f: TaskFilters, project: string | undefined): TasksState {
  const { local } = useDashboardPlace(); // other machines are listed from the laptop only; a remote dashboard never asks
  const board = f.mode === "board";
  const limit = board ? COLUMN_LIMIT : TASKS_PAGE_DEFAULT;
  const key = filterKey(f, project) + limit + board;
  // The filters are part of the name, so no set of filters ever shows another's rows.
  const name = `${TASKS_PATH}?k=${encodeURIComponent(key)}`;
  const held = useHeld<Rows>(name);
  const rows = held.data ?? NO_ROWS;
  const remotes = useHeld<RemoteSource[]>(REMOTES_HELD, f.allMachines && local === true);
  const [fail, setFail] = useState<{ name: string; error: string } | null>(null);
  const [tick, setTick] = useState(0);
  const fRef = useRef(f);
  fRef.current = f;
  // The toolbar's counts stay while filters never seen before are read.
  const counts = useRef(rows.counts);
  counts.current = rows.counts ?? counts.current;
  const change = useCallback((next: (s: Rows) => Rows) => {
    holdAnswer(name, next((peek(heldKey(name))?.data as Rows | undefined) ?? NO_ROWS));
    setFail(null);
  }, [name]);
  const failed = useCallback((e: unknown) => setFail({ name, error: whyFailed(e) }), [name]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const cur = fRef.current;
        // A node list that cannot be read leaves the other machines as they were.
        const remotesP = cur.allMachines && local === true ? loadRemotes().catch(() => null) : Promise.resolve(null);
        if (cur.mode === "board") {
          // One page per column: a column's cards never depend on how busy the others are.
          const pages = await Promise.all(columnStatuses(cur).map(async (status) => ({ status, page: await fetchTasks(queryOf({ ...cur, statuses: [status] }, project, COLUMN_LIMIT)) })));
          const others = await remotesP;
          if (!alive) return;
          if (others) holdAnswer(REMOTES_HELD, others);
          change((s) => ({ ...columnState(mergeColumns(s.items, s.columnNext, pages)), next: null, counts: pages[0]?.page.counts }));
          return;
        }
        const [page, others] = await Promise.all([fetchTasks(queryOf(cur, project, limit)), remotesP]);
        if (!alive) return;
        if (others) holdAnswer(REMOTES_HELD, others);
        // A poll refreshes page 1 only: rows "Load more" added stay, and so does the cursor past them.
        change((s) => ({ items: mergeFirstPage(s.items, page.items, limit), counts: page.counts, next: s.items.length > limit ? s.next : page.next, columnNext: {} }));
      } catch (e) {
        if (alive) failed(e);
      }
    };
    void load();
    const stop = startVisiblePoll(load, TASKS_TICK_MS);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => { alive = false; stop(); window.removeEventListener("focus", onFocus); };
  }, [name, tick, project, limit, local, change, failed]);
  const loadMore = useCallback(() => {
    if (!rows.next) return;
    fetchTasks(queryOf(fRef.current, project, limit, rows.next)).then(
      (p) => change((s) => ({ ...s, items: [...s.items, ...p.items.filter((i) => !s.items.some((o) => o.id === i.id))], next: p.next, counts: p.counts })),
      failed,
    );
  }, [rows.next, project, limit, change, failed]);
  const loadMoreColumn = useCallback((status: TaskStatus) => {
    const cursor = rows.columnNext[status];
    if (!cursor) return;
    fetchTasks(queryOf({ ...fRef.current, statuses: [status] }, project, COLUMN_LIMIT, cursor)).then(
      (p) => change((s) => ({ ...s, ...columnState(appendColumn(s.items, s.columnNext, status, p)), counts: p.counts })),
      failed,
    );
  }, [rows.columnNext, project, change, failed]);
  const error = fail?.name === name ? fail.error : null;
  return {
    ...rows, counts: counts.current, remotes: remotes.data ?? NO_REMOTES, error, loading: !held.data && !error, restored: held.restored,
    reload: () => setTick((t) => t + 1), loadMore, loadMoreColumn,
  };
}
