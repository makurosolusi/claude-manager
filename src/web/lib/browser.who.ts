import type { ManagerRow } from "../../server/managers.types.ts";
import { callNameOf } from "./manager.callname.ts";
import { homeFromCwds, projectLabel } from "./managers.list.ts";

// Who drove a browser session, for the Browser page: the manager's call name, its animal (the id ManagerAvatar draws)
// and its project. A live session names it by `chat`, a history row by `by`; both are the manager's session id.
// An old row without one, or a manager no longer listed, reads as the persona nickname of the session's agent.

export interface BrowserDriver {
  /** Call name ("parrot"), else the persona nickname of the agent. */
  call: string;
  /** The `animal` id for ManagerAvatar; null when unknown. */
  animal: string | null;
  /** Project name ("shop"); null when the manager is not known. */
  project: string | null;
  /** The manager's id when it is in the list. */
  id: string | null;
}

type ManagerFields = Pick<ManagerRow, "id" | "callName" | "agent" | "animal" | "cwd">;

/** The manager behind `by` (or a live session's `chat`) among `managers`; `agent` is the row's agent, used for the persona fallback. */
export function driverOf(by: string | null | undefined, managers: readonly ManagerFields[], agent: string): BrowserDriver {
  const m = by ? managers.find((x) => x.id === by) : undefined;
  if (!m) return { call: callNameOf({ agent }), animal: null, project: null, id: null };
  const home = homeFromCwds(managers.map((x) => x.cwd));
  return { call: callNameOf(m), animal: m.animal ?? null, project: projectLabel(m.cwd, home).name, id: m.id };
}
