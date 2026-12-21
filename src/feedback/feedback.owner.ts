import { basename } from "node:path";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { projectKey } from "./feedback.project.ts";
import { knownProjectCwds } from "./feedback.projects.ts";
import type { InboxRow } from "./feedback.view.types.ts";

/** Where a report belongs on this machine: the folder name only (never a path) and the manager that looks after it. */
export type Place = NonNullable<InboxRow["place"]>;

/** Pinned first, then still running, then the newest. */
function better(a: ManagerRecord, b: ManagerRecord): ManagerRecord {
  const rank = (m: ManagerRecord) => [m.pinned ? 1 : 0, m.status === "exited" ? 0 : 1] as const;
  const [ra, rb] = [rank(a), rank(b)];
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! > rb[i]! ? a : b;
  return a.createdAt >= b.createdAt ? a : b;
}

/** The place of each project key this machine knows; keys with no known folder are left out. */
export function placesOf(keys: string[]): Record<string, Place> {
  const wanted = new Set(keys);
  const folders = new Map<string, string[]>();
  for (const cwd of knownProjectCwds()) {
    const key = projectKey(cwd);
    if (wanted.has(key)) folders.set(key, [...(folders.get(key) ?? []), cwd]);
  }
  let managers: ManagerRecord[] = [];
  try {
    managers = loadState().managers;
  } catch {
    // broken host state: the folder still shows, without a manager
  }
  const out: Record<string, Place> = {};
  for (const [key, cwds] of folders) {
    const mine = managers.filter((m) => cwds.includes(m.cwd));
    const best = mine.length ? mine.reduce(better) : null;
    out[key] = { folder: basename(cwds[0]!), managerId: best?.id ?? null, managerName: best ? (best.name ?? basename(best.cwd)) : null };
  }
  return out;
}
