import type { Database } from "bun:sqlite";
import type { ManagerRecord } from "../host/manager.record.ts";
import { MOVES_ALONG, moveOpenWork } from "./tasks.handover.ts";
import { canonKey } from "./tasks.samefolder.ts";

// Open work of a chat that was removed gets a living chat of the same project (docs/plans/nothing-forgotten-t2061.md, package F).

export type AdoptChat = Pick<ManagerRecord, "id" | "cwd" | "projectKey" | "mode" | "pinned" | "createdAt" | "unattended" | "central">;

/** The chat that takes over work of project `key`: its pinned one, else its newest; never one that works alone, a terminal, or Central. */
function heirOf(db: Database, managers: readonly AdoptChat[], key: string): string | null {
  const fit = managers.filter((m) => m.mode === "chat" && !m.unattended && !m.central && canonKey(db, m.projectKey, m.cwd) === key);
  fit.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));
  return fit[0]?.id ?? null;
}

/**
 * Gives the open tasks, questions and unfiled messages of chats that no longer exist to a chat of their project. `noChat` counts
 * what stays because the project has none. Work without a chat is not looked at. Safe on every tick: nothing found, nothing written.
 */
export function adoptWork(db: Database, managers: readonly AdoptChat[]): { moved: number; noChat: number } {
  const alive = new Set(managers.map((m) => m.id));
  const lost = db.query<{ managerId: string; project: string; n: number }, []>(`SELECT manager_id AS managerId, project, SUM(n) AS n FROM (${
    Object.entries(MOVES_ALONG).map(([table, where]) => `SELECT manager_id, project, COUNT(*) AS n FROM ${table} WHERE manager_id IS NOT NULL AND ${where} GROUP BY manager_id, project`).join(" UNION ALL ")
  }) GROUP BY manager_id, project`).all().filter((r) => !alive.has(r.managerId));
  const out = { moved: 0, noChat: 0 };
  for (const { managerId, project, n } of lost) {
    const to = heirOf(db, managers, canonKey(db, project));
    if (to === null) out.noChat += n;
    else out.moved += moveOpenWork(db, managerId, to, project);
  }
  return out;
}
