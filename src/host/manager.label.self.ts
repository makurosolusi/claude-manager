import type { PeerIdentity } from "../control/peer.identity.ts";
import { loadState } from "./host.state.ts";
import { backfillLabels, machineName, selfIdentity } from "./manager.label.ts";
import type { ManagerRecord } from "./manager.record.ts";

/** The host's managers with the labels the host gives them at its next load (the same backfill), so a record not saved since cannot clash. */
function labelled(machine: string): ManagerRecord[] {
  const managers = loadState().managers.filter((m) => !!m && typeof m === "object");
  backfillLabels(managers, machine);
  return managers;
}

/** Who host manager `managerId` is, for a reply leaving this machine; null when the state has no such record (or can't be read: one stderr line). */
export function hostManagerIdentity(managerId: string, what: string): PeerIdentity | null {
  try {
    const managers = labelled(machineName());
    const rec = managers.find((m) => m.id === managerId);
    return rec ? selfIdentity(managerId, rec.cwd, managers) : null;
  } catch (err) {
    process.stderr.write(`${what}: host state unreadable, so the reply names no sender (${(err as Error).message})\n`);
    return null;
  }
}

/**
 * Who `managerId` (working in `cwd`) is on this machine, read from the host's state file: its record's label, else one
 * made from this machine and folder. An unreadable state file is one stderr line, never a failed report or send.
 */
export function callerIdentity(managerId: string | null, cwd: string, what: string, machine = machineName()): PeerIdentity {
  let managers: ManagerRecord[] = [];
  try {
    managers = labelled(machine);
  } catch (err) {
    process.stderr.write(`${what}: host state unreadable, so the label is made from this folder (${(err as Error).message})\n`);
  }
  return selfIdentity(managerId, cwd, managers, machine);
}
