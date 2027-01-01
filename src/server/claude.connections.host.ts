import { readList } from "../claude/connection.store.ts";
import { recordResult } from "../claude/connections.state.ts";
import { findEntry, ownerPick } from "../claude/connections.use.ts";
import type { ConnTestResult, ConnUsedBy, Fingerprint } from "../claude/connections.types.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import type { HostEnvFound } from "../host/connection.hostenv.ts";
import type { HostResult } from "../host/host.types.ts";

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

/** The chat's connection, asked just now. HostDownError when the host is not running. */
export async function lookNow(managerId: string | undefined): Promise<HostResult<"connections.look">> {
  try {
    return await hostCall<HostResult<"connections.look">>({ verb: "connections.look", args: { managerId } });
  } catch (err) {
    if (err instanceof HostDownError) throw err;
    throw new Error(`connections.look: ${(err as Error).message}`, { cause: err });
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

/**
 * A real call's result on entry `id` (Test, Switch now's check): the host records it (ok clears the exhausted mark and
 * resumes parked chats); with the host down it is written here, as `useConnection` does. Host refusals pass through.
 */
export async function recordCheck(id: string, r: Pick<ConnTestResult, "ok" | "errorClass">): Promise<void> {
  try {
    await hostCall({ verb: "connections.checked", args: { id, ok: r.ok, errorClass: r.errorClass } });
  } catch (err) {
    if (!(err instanceof HostDownError)) throw new Error(`connections.checked ${id}: ${(err as Error).message}`, { cause: err });
    recordResult(findEntry(readList(), id), r.ok ? { ok: true } : { ok: false, errorClass: r.errorClass ?? "unknown" }, new Date(), true);
  }
}

/** Credentials in the host's own env (chats ignore them). HostDownError when the host is not running. */
export const hostEnvNow = async (): Promise<HostEnvFound[]> => (await hostCall<{ found: HostEnvFound[] }>({ verb: "connections.hostEnv", args: {} })).found;

/** The owner's "Move to Connections" for the host env's token; the host writes the entry. HostDownError when it's down. */
export const importHostEnvNow = (): Promise<{ id: string; name: string; fp: Fingerprint }> => hostCall({ verb: "connections.importHostEnv", args: {} });
