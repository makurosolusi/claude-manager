// The Tasks card's finished tasks: the read-only list of the last ones done or cancelled.
import { useEffect, useState } from "react";
import type { StepFrom } from "../../board/board.types.ts";
import { TASKS_PAGE_MAX, type Task } from "../../tasks/tasks.types.ts";
import { fetchTasks, whyFailed } from "@/lib/tasks.client.ts";

/** How many finished tasks are read. */
export const DONE_LIMIT = 20;

/** One finished or cancelled task; `at` is when it ended (null when unknown). */
export interface DoneRow { id: string; title: string; cancelled: boolean; at: number | null; createdAt?: number; from?: StepFrom }

/** Finished and cancelled tasks, newest first. */
export function doneRows(items: readonly (Pick<Task, "id" | "title" | "status" | "doneAt" | "updatedAt"> & Partial<Pick<Task, "createdAt">> & { from?: StepFrom })[]): DoneRow[] {
  return items
    .map((t) => ({ id: `T-${t.id}`, title: t.title, cancelled: t.status === "cancelled", at: t.doneAt ?? t.updatedAt, ...(t.createdAt === undefined ? {} : { createdAt: t.createdAt }), ...(t.from ? { from: t.from } : {}) }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** `total`: how many there are, given only when a page did not hold them all. */
type Read = { rows: DoneRow[] | null; error: string | null; total?: number };

/**
 * This manager's last DONE_LIMIT finished or cancelled tasks (with `q`: those that match it, as many as one page holds), read while
 * `managerId` is given and again when `refresh` changes; null until the first answer to that `q`. `status`: other tasks than those.
 */
export function useDoneTasks(managerId: string | undefined, refresh: string, q = "", status = "done,cancelled"): Read {
  const [state, setState] = useState<Read & { q: string }>({ q, rows: null, error: null });
  useEffect(() => {
    if (!managerId) return;
    let alive = true;
    fetchTasks({ manager: managerId, status, docs: "hide", requests: "hide", ...(q ? { q, limit: TASKS_PAGE_MAX } : { limit: DONE_LIMIT }) }).then(
      (p) => { if (alive) setState({ q, rows: doneRows(p.items), error: null, ...(p.next ? { total: p.counts.done + p.counts.cancelled } : {}) }); },
      (e: unknown) => { if (alive) setState((s) => ({ q, rows: s.q === q ? s.rows : null, total: s.q === q ? s.total : undefined, error: whyFailed(e) })); },
    );
    return () => { alive = false; };
  }, [managerId, refresh, q, status]);
  return state.q === q ? state : { rows: null, error: null };
}
