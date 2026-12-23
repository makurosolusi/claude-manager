// The Work widget's parts (next, to check, stuck, now, done): the remembered open one and the read-only list of finished tasks.
import { useEffect, useState } from "react";
import type { Task } from "../../tasks/tasks.types.ts";
import { fetchTasks, whyFailed } from "@/lib/tasks.client.ts";

export type WorkPart = "next" | "check" | "stuck" | "doing" | "done";
export const WORK_PARTS: readonly { id: WorkPart; label: string }[] = [{ id: "next", label: "next" }, { id: "check", label: "to check" }, { id: "stuck", label: "stuck" }, { id: "doing", label: "now" }, { id: "done", label: "Done" }];
/** localStorage key of the part last opened in this browser. */
export const WORK_TAB_KEY = "cm-dock-work-tab";
/** How many finished tasks the Done part reads. */
export const DONE_LIMIT = 20;

/** The remembered part; none open when unset, junk or storage is blocked. */
export function loadWorkPart(): WorkPart | null {
  try {
    const v = localStorage.getItem(WORK_TAB_KEY);
    return WORK_PARTS.find((t) => t.id === v)?.id ?? null;
  } catch {
    return null; // no storage (server render, blocked): the short card is the right answer
  }
}

/** Remembers the open part ("" = none); a blocked storage only costs the preference, so it is reported and otherwise ignored. */
export function saveWorkPart(part: WorkPart | null): void {
  try {
    localStorage.setItem(WORK_TAB_KEY, part ?? "");
  } catch (e) {
    console.warn(`pref: could not save ${WORK_TAB_KEY}`, e);
  }
}

/** One finished or cancelled task; `at` is when it ended (null when unknown). */
export interface DoneRow { id: string; title: string; cancelled: boolean; at: number | null }

/** Finished and cancelled tasks, newest first. */
export function doneRows(items: readonly Pick<Task, "id" | "title" | "status" | "doneAt" | "updatedAt">[]): DoneRow[] {
  return items
    .map((t) => ({ id: `T-${t.id}`, title: t.title, cancelled: t.status === "cancelled", at: t.doneAt ?? t.updatedAt }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** This manager's last DONE_LIMIT finished or cancelled tasks, read while `managerId` is given and again when `refresh` changes; null until the first answer. */
export function useDoneTasks(managerId: string | undefined, refresh: string): { rows: DoneRow[] | null; error: string | null } {
  const [state, setState] = useState<{ rows: DoneRow[] | null; error: string | null }>({ rows: null, error: null });
  useEffect(() => {
    if (!managerId) return;
    let alive = true;
    fetchTasks({ manager: managerId, status: "done,cancelled", docs: "hide", limit: DONE_LIMIT }).then(
      (p) => { if (alive) setState({ rows: doneRows(p.items), error: null }); },
      (e: unknown) => { if (alive) setState((s) => ({ ...s, error: whyFailed(e) })); },
    );
    return () => { alive = false; };
  }, [managerId, refresh]);
  return state;
}
