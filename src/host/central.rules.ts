// T-854 Central agent: the shared rules every track uses (docs/plans/central-agent-t854.md, step 0).
// Owner -> Central -> project managers -> workers. A project manager stays in its own project; anything across projects goes
// through Central. Every rule applies only while a Central exists, so a host without one behaves exactly as before.

import type { ManagerRecord } from "./manager.record.ts";

type Rec = Pick<ManagerRecord, "id" | "projectKey" | "cwd"> & { central?: true };

/** What a refused manager is told. */
export const CENTRAL_HINT =
  "Stay in your own project: cross-project work goes through Central. Ask it with central_report (kind ask), tell the owner, or ask the owner to name that manager in a message to you.";

/** The Central record, when one exists. */
export function centralOf<T extends Rec>(list: readonly T[]): T | undefined {
  return list.find((m) => m.central === true);
}

/** True when `id` is the Central manager. */
export function isCentral(id: string | null | undefined, list: readonly Rec[]): boolean {
  return !!id && centralOf(list)?.id === id;
}

/** What an agent does to its target: `message` (report up, open a thread) is the only action allowed on Central. */
export type CrossAction = "message" | "act";
export type CrossTarget = { projectKey: string } | { cwd: string } | { managerId: string };

/**
 * Null when the agent `callerId` may do `action` on `target`, else the refusal text. Only agent callers come here: the owner
 * (no agent marker) is let through by the caller before. Allowed: any call while no Central exists, Central itself, a target
 * in the caller's own project, and a message to Central (reporting up). Fail-closed: an agent with no id or one that isn't a
 * known manager is refused, and so is every action on Central but a message (forget, stop, unpin, mode...).
 */
export function crossProjectRefusal(callerId: string | null | undefined, target: CrossTarget, list: readonly Rec[], action: CrossAction = "act"): string | null {
  const central = centralOf(list);
  if (!central || (!!callerId && central.id === callerId)) return null;
  const toCentral = "managerId" in target ? target.managerId === central.id : "cwd" in target ? target.cwd === central.cwd : target.projectKey === central.projectKey;
  if (toCentral) return action === "message" ? null : CENTRAL_HINT;
  const caller = callerId ? list.find((m) => m.id === callerId) : undefined;
  if (!caller) return CENTRAL_HINT;
  let key: string | undefined;
  if ("managerId" in target) {
    key = list.find((m) => m.id === target.managerId)?.projectKey;
    if (key === undefined) return null; // unknown target: the caller's own lookup reports it
  } else if ("projectKey" in target) key = target.projectKey;
  else {
    const hit = list.find((m) => m.cwd === target.cwd);
    if (!hit) return target.cwd === caller.cwd || target.cwd.startsWith(`${caller.cwd}/`) ? null : CENTRAL_HINT;
    key = hit.projectKey;
  }
  return key === caller.projectKey ? null : CENTRAL_HINT;
}

/** Null when the caller may use a Central-only power (drive the owner's dashboard, nodes send/reply), else the refusal text. */
export function centralOnlyRefusal(callerId: string | null | undefined, list: readonly Rec[]): string | null {
  if (!callerId) return null;
  const central = centralOf(list);
  if (!central || central.id === callerId) return null;
  if (!list.some((m) => m.id === callerId)) return null;
  return "Only Central does this while a Central exists: ask it with central_report (kind ask).";
}
