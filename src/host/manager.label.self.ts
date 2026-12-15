import type { PeerIdentity } from "../control/peer.identity.ts";
import { loadState } from "./host.state.ts";
import { machineName, selfIdentity } from "./manager.label.ts";
import type { ManagerRecord } from "./manager.record.ts";

/**
 * Who `managerId` (working in `cwd`) is on this machine, read from the host's state file: its record's label, else one
 * made from this machine and folder. An unreadable state file is one stderr line, never a failed report or send.
 */
export function callerIdentity(managerId: string | null, cwd: string, what: string, machine = machineName()): PeerIdentity {
  let managers: ManagerRecord[] = [];
  try {
    managers = loadState().managers;
  } catch (err) {
    process.stderr.write(`${what}: host state unreadable, so the label is made from this folder (${(err as Error).message})\n`);
  }
  return selfIdentity(managerId, cwd, managers, machine);
}
