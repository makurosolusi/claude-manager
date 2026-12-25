// The Tasks card's finished tasks: the read-only list of the last ones done or cancelled.
import { useEffect, useState } from "react";
import type { StepFrom } from "../../board/board.types.ts";
import type { Task } from "../../tasks/tasks.types.ts";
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

/** This manager's last DONE_LIMIT finished or cancelled tasks, read while `managerId` is given and again when `refresh` changes; null until the first answer. */
export function useDoneTasks(managerId: string | undefined, refresh: string): { rows: DoneRow[] | null; error: string | null } {
  const [state, setState] = useState<{ rows: DoneRow[] | null; error: string | null }>({ rows: null, error: null });
  useEffect(() => {
    if (!managerId) return;
    let alive = true;
    fetchTasks({ manager: managerId, status: "done,cancelled", docs: "hide", requests: "hide", limit: DONE_LIMIT }).then(
      (p) => { if (alive) setState({ rows: doneRows(p.items), error: null }); },
      (e: unknown) => { if (alive) setState((s) => ({ ...s, error: whyFailed(e) })); },
    );
    return () => { alive = false; };
  }, [managerId, refresh]);
  return state;
}
