// What the local gateway itself saw fail upstream, per host process, so the host can name a cause when Claude Code
// reports a failed turn with no API status. In memory only: a restart forgets it (the chat's `gw` stamp covers that).

export interface GatewayFailure {
  entryId: string;
  /** Epoch ms. */
  at: number;
  kind: "stream" | "status" | "network" | "gone";
  /** The upstream HTTP status; null for stream, network and gone. */
  status: number | null;
  type: string;
}

/** Newest failures kept per entry. */
const KEEP = 20;
const byEntry = new Map<string, GatewayFailure[]>();

export function noteFailure(f: GatewayFailure): void {
  const list = byEntry.get(f.entryId) ?? [];
  list.push(f);
  if (list.length > KEEP) list.shift();
  byEntry.set(f.entryId, list);
}

/** The newest failure of `entryId` within `sinceMs` before `now`, or null. */
export function recentFailure(entryId: string, sinceMs: number, now: number = Date.now()): GatewayFailure | null {
  const list = byEntry.get(entryId) ?? [];
  return list.findLast((f) => now - f.at <= sinceMs) ?? null;
}

export function resetFailures(): void {
  byEntry.clear();
}
