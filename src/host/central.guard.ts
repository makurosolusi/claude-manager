import type { Caller } from "../control/control.caller.ts";
import { centralOf, CENTRAL_HINT, crossProjectRefusal, type CrossAction, type CrossTarget } from "./central.rules.ts";
import type { ManagerRecord } from "./manager.record.ts";

// T-854 Central: the cross-project guard every server write route on another manager uses (managers, workers, mode, division,
// model, checkpoint). The owner (no agent marker) is never refused, and nothing is read from the host for the owner.

const FORBIDDEN = 403;

/** Reads the host's records through a route's own (injectable) host caller. */
export const listVia = (call: (req: { verb: "list"; args: Record<string, never> }) => Promise<unknown>) => async (): Promise<readonly ManagerRecord[]> =>
  ((await call({ verb: "list", args: {} })) as { managers: ManagerRecord[] }).managers;

/**
 * The refusal text when agent `caller` may not do `action` on `target` while a Central exists, else null. `target` may be
 * worked out from the records; null there means it can't be (a session the host doesn't know): refused unless the caller is Central.
 */
export async function crossProjectCheck(
  caller: Caller | undefined,
  target: CrossTarget | ((list: readonly ManagerRecord[]) => CrossTarget | null),
  list: () => Promise<readonly ManagerRecord[]>,
  action: CrossAction = "act",
): Promise<string | null> {
  if (!caller?.agent) return null;
  const managers = await list();
  const t = typeof target === "function" ? target(managers) : target;
  if (t) return crossProjectRefusal(caller.id, t, managers, action);
  const central = centralOf(managers);
  return central && central.id !== caller.id ? CENTRAL_HINT : null;
}

/** `crossProjectCheck` as a 403 Response with the hint, or null when allowed. */
export async function crossProjectResponse(...a: Parameters<typeof crossProjectCheck>): Promise<Response | null> {
  const refusal = await crossProjectCheck(...a);
  return refusal ? Response.json({ error: refusal }, { status: FORBIDDEN }) : null;
}
