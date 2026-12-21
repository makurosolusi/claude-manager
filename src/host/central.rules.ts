// T-854 Central agent: the shared rules every track uses (docs/plans/central-agent-t854.md, step 0).
// Owner -> Central -> project managers -> workers. A project manager stays in its own project; anything across projects goes
// through Central. Every rule applies only while a Central exists, so a host without one behaves exactly as before.

import type { ManagerRecord } from "./manager.record.ts";

type Rec = Pick<ManagerRecord, "id" | "projectKey" | "cwd"> & { central?: true };

/** What a refused manager is told. */
export const CENTRAL_HINT =
  "Stay in your own project: cross-project work goes through Central. Ask it with central_report (kind ask), or tell the owner.";

/** The Central record, when one exists. */
export function centralOf<T extends Rec>(list: readonly T[]): T | undefined {
  return list.find((m) => m.central === true);
}

/** True when `id` is the Central manager. */
export function isCentral(id: string | null | undefined, list: readonly Rec[]): boolean {
  return !!id && centralOf(list)?.id === id;
}

/**
 * Null when the caller may act on `target`, else the refusal text. Allowed: the owner (no caller id), Central itself, a caller
 * that isn't a known manager (a worker or a script: other rules cover them), any call while no Central exists, a target in the
 * caller's own project, and a target that is Central (reporting up).
 */
export function crossProjectRefusal(
  callerId: string | null | undefined,
  target: { projectKey: string } | { cwd: string } | { managerId: string },
  list: readonly Rec[],
): string | null {
  if (!callerId) return null;
  const central = centralOf(list);
  if (!central || central.id === callerId) return null;
  const caller = list.find((m) => m.id === callerId);
  if (!caller) return null;
  let key: string | undefined;
  if ("managerId" in target) {
    if (target.managerId === central.id) return null;
    key = list.find((m) => m.id === target.managerId)?.projectKey;
    if (key === undefined) return null; // unknown target: the caller's own lookup reports it
  } else if ("projectKey" in target) key = target.projectKey;
  else {
    if (target.cwd === central.cwd) return null;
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
