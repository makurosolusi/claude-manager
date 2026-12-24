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

/** The open chat's items, then all others (those of no manager too), each in the host's order. */
export const splitByChat = (items: readonly NeedItem[], chat: string) => ({
  own: items.filter((i) => i.managerId === chat),
  others: items.filter((i) => i.managerId !== chat),
});
