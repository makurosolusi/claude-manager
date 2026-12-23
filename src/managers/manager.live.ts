import type { ManagerRecord } from "../host/manager.record.ts";

// One rule for "this project already has a manager", shared by the dashboard's start route and the web pages, so a
// click on New chat (or `managers start`) never starts a second manager in a project without the owner saying so.

/** Error code of a start refused because the project already has a live manager (the body carries `existing`). */
export const MANAGER_EXISTS = "manager-exists";

/** Error code of a start or message refused at the manager cap with every manager busy. */
export const MANAGERS_BUSY = "managers-busy";

/** The manager a refused start points at: its id and its permanent label ("<machine> · <project>"). */
export interface ExistingManager { id: string; label: string }

type Candidate = Pick<ManagerRecord, "id" | "status" | "pinned" | "createdAt" | "lastEventAt" | "label" | "unattended" | "name">;

/** Running, waiting or suspended (resumable): anything but an ended record. A job's unattended run is not the project's manager. */
export const isLiveManager = (m: Pick<Candidate, "status" | "unattended">): boolean => m.status !== "exited" && !m.unattended;

/** The live manager among one project's records: the pinned one first, else the most recently active; undefined when none. */
export function liveManagerOf<T extends Candidate>(projectManagers: readonly T[]): T | undefined {
  const live = projectManagers.filter(isLiveManager);
  const recent = (m: T) => m.lastEventAt ?? m.createdAt ?? "";
  return live.find((m) => m.pinned) ?? [...live].sort((a, b) => recent(b).localeCompare(recent(a)))[0];
}

/** The label shown for `m` in the confirm: its permanent label, else its name, else its id. */
export const existingOf = (m: Candidate): ExistingManager => ({ id: m.id, label: m.label ?? m.name ?? m.id });

/** The one sentence the dialog, the API and the CLI show. */
export const existsMessage = (label: string): string => `${label} is already running in this project.`;
