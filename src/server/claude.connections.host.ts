import { ownerPick } from "../claude/connections.use.ts";
import type { ConnUsedBy, Fingerprint } from "../claude/connections.types.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import type { HostEnvFound } from "../host/connection.hostenv.ts";

// The connections API's calls into the host: who uses what, hot swap after an owner change, the owner's pick, and the
// credentials in the host's own env (names and fingerprints only).

/** Who uses which entry; null when the host is down (the view then says usedBy is unknown). */
export async function usedByNow(): Promise<Record<string, ConnUsedBy> | null> {
  try {
    return (await hostCall<{ usedBy: Record<string, ConnUsedBy> }>({ verb: "connections.usedBy", args: {} })).usedBy;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw new Error(`connections.usedBy: ${(err as Error).message}`, { cause: err });
  }
}

/** After an owner change: quiet sessions hot-swap now. Host down is fine: the next spawn reads the file. */
export async function applyNow(): Promise<void> {
  try {
    await hostCall({ verb: "connections.apply", args: {} });
  } catch (err) {
    if (!(err instanceof HostDownError)) throw new Error(`saved, but connections.apply failed: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Owner pick ("Switch now", `connection use`): the host runs ownerPick, hot-swaps and notifies; with the host down the
 * pick is written here (new spawns read it). The caller checks the owner. Host refusals (404, 409) pass through.
 */
export async function useConnection(id: string): Promise<void> {
  try {
    await hostCall({ verb: "connections.use", args: { id } });
  } catch (err) {
    if (!(err instanceof HostDownError)) throw err;
    ownerPick(id);
  }
}

/** Credentials in the host's own env (chats ignore them). HostDownError when the host is not running. */
export const hostEnvNow = async (): Promise<HostEnvFound[]> => (await hostCall<{ found: HostEnvFound[] }>({ verb: "connections.hostEnv", args: {} })).found;

/** The owner's "Move to Connections" for the host env's token; the host writes the entry. HostDownError when it's down. */
export const importHostEnvNow = (): Promise<{ id: string; name: string; fp: Fingerprint }> => hostCall({ verb: "connections.importHostEnv", args: {} });
