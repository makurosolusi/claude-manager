import type { ManagerRow, ManagersList } from "../../server/managers.types.ts";
import { ManagersApiError } from "./managers.client.ts";
import { projectLabel } from "./managers.list.ts";

// Home's view helpers. Its quick-send box is gone (Workspace covers chatting); what is left names managers and spots the first run.

const ID_SHOWN = 4;

/** The host is down, the owner did not stop it, and nothing is known to run on it: offer the first chat instead of a failure. `budgeted` holds every manager in the host's state file. */
export const isFirstRun = (data: ManagersList | undefined, error: Error | undefined, budgeted: Record<string, unknown> | undefined): boolean =>
  error instanceof ManagersApiError && error.startHost && !error.stoppedByOwner &&
  (data ? data.managers.length === 0 : budgeted !== undefined && Object.keys(budgeted).length === 0);

/** Display name of each manager, as its card shows it; two with the same name get the start of their id. */
export function targetNames(rows: readonly ManagerRow[]): Record<string, string> {
  const base = (m: ManagerRow) => m.name ?? projectLabel(m.cwd, null).name;
  const count = (n: string) => rows.filter((m) => base(m) === n).length;
  return Object.fromEntries(rows.map((m) => [m.id, count(base(m)) > 1 ? `${base(m)} (${m.id.slice(0, ID_SHOWN)})` : base(m)]));
}
