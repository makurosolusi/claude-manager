import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { projectOf } from "@/components/managers.persona.ts";
import { isCentralRow } from "./central.ts";
import { callNameOf } from "./manager.callname.ts";

// Whose an item of "Needs you" is: the manager that asks, and whether that is the open chat's.

/** The manager's call name, then its project's short name; Central has its name only, and so does a folder privacy mode hid. */
export function originOf(m: ManagerRow): string {
  const project = isCentralRow(m) ? null : projectOf(m.cwd);
  return project ? `${callNameOf(m)} · ${project}` : callNameOf(m);
}

/** The open project of a page: its folder's id and the ids of the tasks it lists. */
export interface NeedProject { root: string; tasks: ReadonlySet<number> }

/**
 * The items of `project`, in the host's order: by the manager's project, else (no manager, or one not listed) by the task. One whose
 * project cannot be told is not among them. The key of a folder is the host's `projectKeyOf`; a chat in the folder itself gives it too,
 * for a folder privacy mode renamed.
 */
export function ofProject(items: readonly NeedItem[], rows: readonly ManagerRow[], project: NeedProject): NeedItem[] {
  const keys = new Set([project.root.replace(/[^a-zA-Z0-9]/g, "-"), ...rows.filter((m) => m.cwd === project.root).map((m) => m.projectKey)]);
  return items.filter((i) => {
    const m = rows.find((r) => r.id === i.managerId);
    return m ? m.cwd === project.root || keys.has(m.projectKey) : i.taskId !== null && project.tasks.has(i.taskId);
  });
}

/** The open chat's items, then all others (those of no manager too), each in the host's order. */
export const splitByChat = (items: readonly NeedItem[], chat: string) => ({
  own: items.filter((i) => i.managerId === chat),
  others: items.filter((i) => i.managerId !== chat),
});
